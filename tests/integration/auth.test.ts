import {createHash, generateKeyPairSync, randomUUID, sign} from 'node:crypto';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {resendDelaySeconds} from '@/lib/auth';
import {parseServerEnv} from '@/env/schema';
import type {AuthMessage} from '@/server/auth/delivery';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {temporaryDatabase} from './temporary-database';

vi.mock('server-only', () => ({}));
const {readProfile} = await import('@/server/account/profile');
const {createStoreAuth} = await import('@/server/auth/create-auth');
const storage = temporaryDatabase(assertLocalDatabase(process.env.TEST_DATABASE_URL, 'test'));
const db = storage.db;
const env = parseServerEnv({...process.env, GOOGLE_CLIENT_ID: 'fixture.apps.example', GOOGLE_CLIENT_SECRET: 'fixture-provider'});
const origin = env.BETTER_AUTH_URL;
const outbox: AuthMessage[] = [];
const clearInbox = vi.fn(async () => {});
const auth = createStoreAuth(db, env, async message => { outbox.push(message); }, clearInbox);
let clientNumber = 0;

beforeAll(() => storage.migrate());
beforeEach(() => { clientNumber++; outbox.length = 0; });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
afterAll(() => storage.close());

function request(path: string, body?: Record<string, unknown>, headers: Record<string, string> = {}) {
  return auth.handler(new Request(origin + '/api/auth' + path, {
    method: body ? 'POST' : 'GET',
    headers: {'content-type': 'application/json', origin, 'x-forwarded-for': '192.0.2.' + clientNumber, ...headers},
    body: body ? JSON.stringify(body) : undefined
  }));
}

function cookies(response: Response) {
  return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
}

function advanceToResend() {
  // The adapter orders deliveries by millisecond. Model the wait enforced by the sign-in form.
  vi.setSystemTime(Date.now() + resendDelaySeconds * 1000);
}

function lastCode() {
  const code = outbox.at(-1)?.code;
  if (!code || !/^\d{6}$/.test(code)) throw new Error('Expected delivery of a six-digit test code.');
  return code;
}

async function register(email: string, password = 'fixture-password') {
  return request('/sign-up/email', {email, password, name: 'Store customer'}, {'x-store-locale': 'en'});
}

function signIn(email: string, password = 'fixture-password') {
  return request('/sign-in/email', {email, password});
}

async function readSession(cookie: string) {
  return (await request('/get-session', undefined, {cookie})).json();
}

describe('store authentication over HTTP', () => {
  it('requires mailbox verification, returns a minimal session and provisions one customer across logins', async () => {
    const email = 'registration@example.com';
    const signup = await register(email);
    expect(signup.status).toBe(200);
    expect(cookies(signup)).not.toContain('session_token');
    expect((await signIn(email)).status).toBe(403);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({channel: 'email', to: email, purpose: 'email-verification', locale: 'en'});
    const code = lastCode();
    const stored = await db.verification.findFirstOrThrow({where: {identifier: {contains: email}}});
    expect(stored.value).not.toContain(code + ':');
    const confirm = () => request('/email-otp/verify-email', {email, otp: code});
    const first = await confirm();
    expect(first.status).toBe(200);
    expect(first.headers.getSetCookie().some(value => value.includes('HttpOnly'))).toBe(true);
    expect((await confirm()).status).toBe(400);
    const session = await readSession(cookies(first));
    expect(session).toEqual({user: {id: expect.any(String), name: 'Store customer'}, session: {expiresAt: expect.any(String)}});
    expect((await signIn(email)).status).toBe(200);
    expect(await db.customer.count({where: {userId: session.user.id}})).toBe(1);
    expect(await readProfile(db, session.user.id)).toMatchObject({email, contacts: {email}, notificationMethod: 'email'});
    expect((await request('/sign-out', {}, {cookie: cookies(first)})).status).toBe(200);
    expect(await readSession(cookies(first))).toBeNull();
  });

  it('changes the mailbox on the same account only after a fresh session proves the new address', async () => {
    const original = 'profile-first@example.test', email = 'profile-replacement@example.test';
    await register(original);
    const cookie = cookies(await request('/email-otp/verify-email', {email: original, otp: lastCode()}));
    const other = cookies(await signIn(original));
    const {user: {id: owner}} = await readSession(cookie);
    const before = (await readProfile(db, owner))!;
    const body = {owner, revision: before.contactRevision.email, email};
    const start = '/profile/request-email', finish = '/profile/confirm-contact';
    expect((await request(start, body)).status).toBe(401);
    expect((await request(start, {...body, owner: 'other'}, {cookie})).status).toBe(409);
    const sent = await request(start, body, {cookie});
    expect(sent.status).toBe(200);
    expect(Object.keys(await sent.json())).toEqual(['sent']);
    expect(outbox.at(-1)).toMatchObject({purpose: 'change-email'});
    const code = lastCode();
    expect((await request(finish, {...body, code}, {cookie: other})).status).toBe(400);
    expect((await request(finish, {...body, email: 'different@example.test', code}, {cookie})).status).toBe(400);
    expect((await request(finish, {...body, code: code === '111111' ? '222222' : '111111'}, {cookie})).status).toBe(400);
    expect(await readProfile(db, owner)).toEqual(before);
    expect((await request(finish, {...body, code}, {cookie})).status).toBe(200);
    expect((await request(finish, {...body, code}, {cookie})).status).toBe(400);
    expect(await readProfile(db, owner)).toMatchObject({email, emailVerified: true, contacts: {email}});
    expect(await readSession(other)).toBeNull();
    expect((await readSession(cookie)).user.id).toBe(owner);
    expect((await signIn(original)).ok).toBe(false);
    expect((await readSession(cookies(await signIn(email)))).user.id).toBe(owner);
  });

  it('prefills only the local test transport and moves phone sign-in to the confirmed number', async () => {
    const email = 'profile-phone@example.test';
    await register(email);
    const cookie = cookies(await request('/email-otp/verify-email', {email, otp: lastCode()}));
    const {user: {id: owner}} = await readSession(cookie);
    const phone = '+14155550201';
    const profile = (await readProfile(db, owner))!;
    const body = {owner, phone, revision: profile.contactRevision.phone};
    const headers = {cookie, 'sec-fetch-site': 'same-origin'};
    vi.stubEnv('NODE_ENV', 'development');
    try {
      const result = await request('/profile/request-phone', body, headers);
      expect(result.status).toBe(200);
      const code = lastCode();
      expect((await result.json()).devOtp === code).toBe(true);
      expect((await readProfile(db, owner))!.phone).toBe('');
      expect((await request('/profile/confirm-contact', {...body, code}, headers)).status).toBe(200);
      expect(await readProfile(db, owner)).toMatchObject({email, phone, phoneVerified: true, contacts: {email, phone}});
      const change = {...body, phone: '+14155550202', revision: (await readProfile(db, owner))!.contactRevision.phone};
      expect((await request('/profile/request-phone', change, headers)).status).toBe(200);
      expect((await request('/profile/confirm-contact', {...change, code: lastCode()}, headers)).status).toBe(200);
      expect(await db.user.count({where: {phoneNumber: phone}})).toBe(0);
      await request('/phone-number/send-otp', {phoneNumber: change.phone});
      const login = await request('/phone-number/verify', {phoneNumber: change.phone, code: lastCode()});
      expect((await readSession(cookies(login))).user.id).toBe(owner);
    } finally {vi.unstubAllEnvs();}
  });

  it('limits attempts, rejects expired proof and keeps occupied contacts with their owner', async () => {
    const email = 'profile-expiry@example.test';
    await register(email);
    const cookie = cookies(await request('/email-otp/verify-email', {email, otp: lastCode()}));
    const {user: {id: owner}} = await readSession(cookie);
    const before = (await readProfile(db, owner))!;
    const body = {owner, phone: '+14155550203', revision: before.contactRevision.phone};
    const send = () => request('/profile/request-phone', body, {cookie});
    const confirm = (code: string) => request('/profile/confirm-contact', {...body, code}, {cookie});
    expect((await send()).status).toBe(200);
    const code = lastCode();
    expect((await send()).status).toBe(429);
    for (let attempt = 0; attempt < 3; attempt++) expect((await confirm(code === '000000' ? '111111' : '000000')).status).toBe(400);
    expect((await (await confirm(code)).json()).code).toBe('TOO_MANY_ATTEMPTS');
    const where = {id: 'profile-phone:' + owner};
    await db.verification.update({where, data: {createdAt: new Date(0)}});
    expect((await send()).status).toBe(200);
    await db.verification.update({where, data: {expiresAt: new Date(0)}});
    expect((await (await confirm(lastCode())).json()).code).toBe('OTP_EXPIRED');
    const occupied = 'claimed-profile@example.test';
    await register(occupied);
    const pending = outbox.length;
    const change = {owner, email: occupied.toUpperCase(), revision: before.contactRevision.email};
    const rejected = await request('/profile/request-email', change, {cookie});
    expect(rejected.status).toBe(400);
    expect((await rejected.json()).code).toBe('CONTACT_UNAVAILABLE');
    expect(outbox).toHaveLength(pending);
    expect(await readProfile(db, owner)).toEqual(before);
    const retry = {...change, email: 'available-contact@example.test'};
    expect((await request('/profile/request-email', retry, {cookie})).status).toBe(200);
    expect((await request('/profile/confirm-contact', {...retry, code: lastCode()}, {cookie})).status).toBe(200);
    expect((await readProfile(db, owner))?.email).toBe(retry.email);
  });

  it('deletes only the confirmed account, checks session freshness and revokes every login', async () => {
    const email = 'delete-account@example.com';
    await register(email);
    const verified = await request('/email-otp/verify-email', {email, otp: lastCode()});
    const first = cookies(verified);
    const second = cookies(await signIn(email));
    const {user} = await readSession(first);
    const customer = await db.customer.findUniqueOrThrow({where: {userId: user.id}});
    await db.customerAddress.create({data: {customerId: customer.id, countryCode: 'UA', city: 'Kyiv', addressLine1: 'Demo Street'}});
    await db.newsletterPreference.create({data: {userId: user.id, subscribed: true}});
    await request('/email-otp/send-verification-otp', {email, type: 'forget-password'});
    expect(await db.verification.count({where: {identifier: {contains: email}}})).toBeGreaterThan(0);
    const erase = (owner: string, cookie: string) => request('/delete-store-account', {owner}, {cookie});
    expect((await erase(user.id, '')).status).toBe(401);
    expect((await erase('previous-account', first)).status).toBe(409);
    await db.session.updateMany({where: {userId: user.id}, data: {createdAt: new Date(0)}});
    expect((await erase(user.id, first)).status).toBe(403);
    expect(clearInbox).not.toHaveBeenCalled();
    const renewed = cookies(await signIn(email));
    clearInbox.mockRejectedValueOnce(new Error('Temporary delivery store failure'));
    expect((await erase(user.id, renewed)).status).toBe(500);
    expect(await readSession(renewed)).not.toBeNull();
    expect(await db.customerAddress.count({where: {customerId: customer.id}})).toBe(1);
    expect((await erase(user.id, renewed)).status).toBe(200);
    expect(clearInbox).toHaveBeenCalledWith(email, null, user.id);
    expect(await db.verification.count({where: {identifier: {contains: email}}})).toBe(0);
    for (const cookie of [first, second, renewed]) expect(await readSession(cookie)).toBeNull();
    expect(await db.user.count({where: {id: user.id}})).toBe(0);
    expect(await db.customerAddress.count({where: {customerId: customer.id}})).toBe(0);
    expect(await db.newsletterPreference.count({where: {userId: user.id}})).toBe(0);
    await register(email);
    const replacement = cookies(await request('/email-otp/verify-email', {email, otp: lastCode()}));
    expect((await readSession(replacement)).user.id).not.toBe(user.id);
    expect((await erase(user.id, replacement)).status).toBe(409);
    expect(await readSession(replacement)).not.toBeNull();
  });

  it('rotates verification codes, enforces the deadline and requires a valid new code', async () => {
    const email = 'resend@example.com';
    await register(email);
    const first = lastCode();
    advanceToResend();
    await request('/email-otp/send-verification-otp', {email, type: 'email-verification'});
    const current = lastCode();
    expect(outbox).toHaveLength(2);
    if (first !== current) expect((await request('/email-otp/verify-email', {email, otp: first})).status).toBe(400);
    const deadline = await db.verification.findFirstOrThrow({where: {identifier: {contains: email}}});
    expect(deadline.expiresAt.getTime() - deadline.createdAt.getTime()).toBeCloseTo(300_000, -3);
    await db.verification.updateMany({where: {identifier: deadline.identifier}, data: {expiresAt: new Date(Date.now() - 1000)}});
    expect((await request('/email-otp/verify-email', {email, otp: current})).status).toBe(400);
    expect((await db.user.findUniqueOrThrow({where: {email}})).emailVerified).toBe(false);
  });

  it('resets a password once and revokes existing sessions', async () => {
    const email = 'recovery@example.com';
    await register(email);
    const verified = await request('/email-otp/verify-email', {email, otp: lastCode()});
    const login = await signIn(email);
    await request('/email-otp/request-password-reset', {email});
    expect(outbox.at(-1)).toMatchObject({channel: 'email', to: email, purpose: 'forget-password', locale: 'en'});
    const reset = () => request('/email-otp/reset-password', {email, otp: lastCode(), password: 'new-fixture-password'});
    expect((await reset()).status).toBe(200);
    expect((await reset()).status).toBe(400);
    expect(await readSession(cookies(verified))).toBeNull();
    expect(await readSession(cookies(login))).toBeNull();
    expect((await signIn(email)).status).toBe(401);
    expect((await signIn(email, 'new-fixture-password')).status).toBe(200);
    const delivered = outbox.length;
    expect((await request('/email-otp/request-password-reset', {email: 'unknown@example.com'})).status).toBe(200);
    expect(outbox).toHaveLength(delivered);
  });

  it('allows one concurrent redemption of a sign-in code and immediately enforces session revocation', async () => {
    const email = 'sessions@example.com';
    await request('/email-otp/send-verification-otp', {email, type: 'sign-in'});
    const otp = lastCode();
    const responses = await Promise.all([1, 2].map(() => request('/sign-in/email-otp', {email, otp, name: 'Reader'})));
    expect(responses.map(r => r.status).sort()).toEqual([200, 400]);
    const original = cookies(responses.find(r => r.ok)!);
    const session = await readSession(original);
    const token = (await db.session.findFirstOrThrow({where: {userId: session.user.id}})).token;
    await request('/email-otp/send-verification-otp', {email, type: 'sign-in'});
    const second = cookies(await request('/sign-in/email-otp', {email, otp: lastCode()}));
    expect((await request('/revoke-session', {token}, {cookie: second})).status).toBe(200);
    expect(await readSession(original)).toBeNull();
    expect(await readSession(second)).toEqual(expect.objectContaining({user: session.user}));
  });

  it('normalizes a Ukrainian number, requires its code and reuses the same phone account', async () => {
    const phoneNumber = '+380501230001';
    expect((await request('/phone-number/send-otp', {phoneNumber: '050 123 00 01'})).status).toBe(200);
    expect(outbox.at(-1)).toMatchObject({channel: 'sms', to: phoneNumber});
    const body = {phoneNumber: '380501230001', code: lastCode()};
    const first = await request('/phone-number/verify', body);
    expect(first.status).toBe(200);
    expect((await request('/phone-number/verify', body)).status).toBe(400);
    expect(await db.user.findUniqueOrThrow({where: {phoneNumber}})).toMatchObject({
      email: expect.stringMatching(/@phone\.store\.invalid$/), emailVerified: false, phoneNumberVerified: true
    });
    const login = await db.user.findUniqueOrThrow({where: {phoneNumber}});
    expect(await readProfile(db, login.id)).toMatchObject({
      email: '', phone: phoneNumber, contacts: {email: '', phone: phoneNumber}, notificationMethod: 'phone'
    });
    await request('/phone-number/send-otp', {phoneNumber});
    const repeat = await request('/phone-number/verify', {phoneNumber, code: lastCode()});
    expect((await readSession(cookies(repeat))).user.id).toBe((await readSession(cookies(first))).user.id);
    expect((await request('/phone-number/send-otp', {phoneNumber: 'abc'})).status).toBe(400);
  });

  it('prefills only the current local email delivery and requires confirmation after a resend', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    try {
      const deliveries = new Map<string, string>();
      const demo = createStoreAuth(db, env, async message => { deliveries.set(message.to, message.code); }, clearInbox);
      const send = async (email: string, path = '/email-otp/send-verification-otp', fields: Record<string, string> = {type: 'sign-in'}) => {
        const response = await demo.handler(new Request(origin + '/api/auth' + path, {
          method: 'POST', headers: {'content-type': 'application/json', origin, 'sec-fetch-site': 'same-origin',
            'x-forwarded-for': '192.0.2.173'}, body: JSON.stringify({email, ...fields})
        }));
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('private, no-store');
        expect(cookies(response)).not.toContain('session_token');
        const {devOtp} = await response.json();
        expect(/^\d{6}$/.test(devOtp) && deliveries.get(email) === devOtp).toBe(true);
        return devOtp;
      };
      const email = 'local-sign-in@example.test';
      const [first] = await Promise.all([send(email), send('local-concurrent@example.test')]);
      advanceToResend();
      const next = await send(email);
      const confirm = (otp: string) => request('/sign-in/email-otp', {email, otp});
      if (first !== next) expect((await confirm(first)).status).toBe(400);
      expect((await confirm(next)).status).toBe(200);
      expect((await confirm(next)).status).toBe(400);
      const signup = 'local-registration@example.test';
      await send(signup, '/sign-up/email', {name: 'Demo', password: 'test-only-password'});
      await send(signup, '/email-otp/request-password-reset', {});
    } finally { vi.unstubAllEnvs(); }
  });

  it('keeps email codes private outside same-origin development with the test provider', async () => {
    const cases = [
      ['production', 'same-origin', {}],
      ['development', 'same-site', {}],
      ['development', 'same-origin', {EMAIL_PROVIDER: 'resend'}],
      ['development', 'same-origin', {DATABASE_URL: 'postgresql://db.example.test/remote'}]
    ] as const;
    for (const [index, [mode, site, overrides]] of cases.entries()) {
      vi.stubEnv('NODE_ENV', mode);
      try {
        const instance = createStoreAuth(db, {...env, ...overrides}, async message => { outbox.push(message); }, clearInbox);
        const response = await instance.handler(new Request(origin + '/api/auth/email-otp/send-verification-otp', {
          method: 'POST', headers: {'content-type': 'application/json', origin, 'sec-fetch-site': site,
            'x-forwarded-for': '192.0.2.' + (174 + index)}, body: JSON.stringify({email: 'private@example.test', type: 'sign-in'})
        }));
        expect(response.status).toBe(200);
        const data = await response.json();
        expect('devOtp' in data || JSON.stringify(data).includes(lastCode())).toBe(false);
      } finally { vi.unstubAllEnvs(); }
    }
  });

  it('prefills only the matching local development SMS and still consumes it once', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    const delivered = new Map<string, string>();
    const demo = createStoreAuth(db, env, async message => { delivered.set(message.to, message.code); }, clearInbox);
    const send = async (phoneNumber: string) => {
      const response = await demo.handler(new Request(origin + '/api/auth/phone-number/send-otp', {
        method: 'POST', headers: {'content-type': 'application/json', origin, 'sec-fetch-site': 'same-origin',
          'x-forwarded-for': '192.0.2.171'}, body: JSON.stringify({phoneNumber})
      }));
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      const {devOtp} = await response.json();
      expect(/^\d{6}$/.test(devOtp) && delivered.get(phoneNumber) === devOtp).toBe(true);
      return devOtp;
    };
    try {
      const phoneNumber = '+14155550188';
      await Promise.all([send(phoneNumber), send('+14155550189')]);
      advanceToResend();
      const code = await send(phoneNumber);
      const verify = () => request('/phone-number/verify', {phoneNumber, code});
      expect((await verify()).status).toBe(200);
      expect((await verify()).status).toBe(400);
    } finally { vi.unstubAllEnvs(); }
  });

  it('keeps SMS codes private outside the same-origin development demo', async () => {
    const send = (instance: typeof auth, site: string) => instance.handler(new Request(origin + '/api/auth/phone-number/send-otp', {
      method: 'POST', headers: {'content-type': 'application/json', origin, 'sec-fetch-site': site,
        'x-forwarded-for': '192.0.2.172'}, body: JSON.stringify({phoneNumber: '+14155550190'})
    }));
    for (const [mode, site] of [['production', 'same-origin'], ['development', 'same-site']] as const) {
      vi.stubEnv('NODE_ENV', mode);
      try {
        const instance = createStoreAuth(db, env, async message => { outbox.push(message); }, clearInbox);
        const response = await send(instance, site);
        expect(response.status).toBe(200);
        const data = await response.json();
        expect('devOtp' in data || JSON.stringify(data).includes(lastCode())).toBe(false);
      } finally { vi.unstubAllEnvs(); }
    }
  });

  it('rejects exhausted and expired phone codes and reports the resend limit', async () => {
    const phoneNumber = '+14155550120';
    const send = () => request('/phone-number/send-otp', {phoneNumber});
    const confirm = (code: string) => request('/phone-number/verify', {phoneNumber, code});
    await send();
    const first = lastCode();
    const wrong = first === '000000' ? '000001' : '000000';
    for (let i = 0; i < 3; i++) expect((await confirm(wrong)).status).toBe(400);
    expect((await confirm(first)).status).toBe(403);
    await send();
    await db.verification.updateMany({where: {identifier: {endsWith: phoneNumber}}, data: {expiresAt: new Date(Date.now() - 1000)}});
    expect((await confirm(lastCode())).status).toBe(400);
    expect((await send()).status).toBe(200);
    const limited = await send();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('x-retry-after'))).toBeGreaterThan(0);
    expect(outbox).toHaveLength(3);
  });
});

const {privateKey} = generateKeyPairSync('rsa', {modulusLength: 2048});

// Only the provider's HTTPS token exchange is replaced. The app still handles state, PKCE and its database.
async function googleCallback(email: string, emailVerified: boolean, names = {}) {
  const start = await request('/sign-in/social', {provider: 'google', callbackURL: '/en/catalog', disableRedirect: true});
  expect(start.status).toBe(200);
  const url = new URL((await start.json()).url);
  const callback = origin + '/api/auth/callback/google';
  expect(url.origin).toBe('https://accounts.google.com');
  expect(url.searchParams.get('scope')?.split(' ').sort()).toEqual(['email', 'openid', 'profile']);
  expect(url.searchParams.get('redirect_uri')).toBe(callback);
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  const encoded = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = {sub: 'fixture-' + email, email, email_verified: emailVerified, name: 'Google shopper', ...names,
    aud: env.GOOGLE_CLIENT_ID, iss: 'https://accounts.google.com', iat: now, exp: now + 300};
  const jwt = encoded({alg: 'RS256', typ: 'JWT'}) + '.' + encoded(claims);
  const token = jwt + '.' + sign('RSA-SHA256', Buffer.from(jwt), privateKey).toString('base64url');
  const code = randomUUID();
  const exchange = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const http = new Request(input, init);
    expect(http.url).toBe('https://oauth2.googleapis.com/token');
    const params = new URLSearchParams(await http.text());
    expect(params.get('code')).toBe(code);
    expect(params.get('redirect_uri')).toBe(callback);
    expect(createHash('sha256').update(params.get('code_verifier')!).digest('base64url')).toBe(url.searchParams.get('code_challenge'));
    return Response.json({access_token: 'provider-fixture', id_token: token, token_type: 'Bearer', expires_in: 300});
  });
  vi.stubGlobal('fetch', exchange);
  const query = new URLSearchParams({state: url.searchParams.get('state')!, code});
  const returned = await request('/callback/google?' + query, undefined, {cookie: cookies(start)});
  expect(exchange).toHaveBeenCalledOnce();
  return returned;
}

describe('Google callback and account linking', () => {
  it('returns to the selected store page with a database session', async () => {
    const email = 'new-google@example.com';
    const result = await googleCallback(email, true);
    expect(result.headers.get('location')).toMatch(/\/en\/catalog$/);
    const session = await readSession(cookies(result));
    expect(session.user.name).toBe('Google shopper');
    expect(await readProfile(db, session.user.id)).toMatchObject({names: {given: 'Google shopper', family: ''}, contacts: {email}});
    expect((await db.account.findFirstOrThrow({where: {userId: session.user.id}})).providerId).toBe('google');
  });

  it('keeps structured Google names and preserves later profile edits on sign-in', async () => {
    const email = 'google-names@example.com';
    const claims = {given_name: 'Alex', family_name: 'Shopper'};
    const result = await googleCallback(email, true, claims);
    const {user} = await readSession(cookies(result));
    expect(await readProfile(db, user.id)).toMatchObject({names: {given: 'Alex', family: 'Shopper'}});
    await db.customer.update({where: {userId: user.id}, data: {firstName: 'Edited'}});
    await googleCallback(email, true, claims);
    expect(await readProfile(db, user.id)).toMatchObject({names: {given: 'Edited', family: 'Shopper'}});
  });

  it.each([[false, true], [true, false], [true, true]])('links local verification %s and provider verification %s only when both hold', async (local, google) => {
    const email = 'link-' + local + '-' + google + '@example.com';
    await register(email);
    if (local) await request('/email-otp/verify-email', {email, otp: lastCode()});
    const user = await db.user.findUniqueOrThrow({where: {email}});
    const result = await googleCallback(email, google);
    expect(await db.account.count({where: {userId: user.id, providerId: 'google'}})).toBe(local && google ? 1 : 0);
    expect(Boolean(await readSession(cookies(result)))).toBe(local && google);
    expect((await readProfile(db, user.id))!.names.given).toBe(local && google ? 'Google shopper' : '');
  });

  it('limits Google scopes and accepts same-origin return destinations', async () => {
    const base = {provider: 'google', disableRedirect: true};
    expect((await request('/sign-in/social', {...base, scopes: ['additional-scope']})).status).toBe(400);
    expect((await request('/sign-in/social', {...base, callbackURL: 'https://other.example/'})).status).toBe(403);
    expect((await request('/sign-out', {}, {origin: 'https://other.example', cookie: 'unrelated=1'})).status).toBe(403);
  });
});

async function openBrowserSession(email: string, agent = 'Unknown client') {
  clientNumber += 1;
  expect((await request('/email-otp/send-verification-otp', {email, type: 'sign-in'})).status).toBe(200);
  const response = await request('/sign-in/email-otp', {email, otp: lastCode()}, {'user-agent': agent});
  expect(response.status).toBe(200);
  return cookies(response);
}

describe('customer session management over HTTP', () => {
  const list = (cookie: string) => request('/account-sessions', undefined, {cookie});
  const end = (cookie: string, owner: string, id: string) => request('/end-account-session', {owner, id}, {cookie});

  it('lists only active owned sessions, puts this browser first and returns display metadata', async () => {
    const email = 'session-list@example.test';
    const current = await openBrowserSession(email, 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Edg/130.0');
    const expired = await openBrowserSession(email);
    const expiredId = (await (await list(expired)).json()).sessions[0].id;
    await db.session.update({where: {id: expiredId}, data: {expiresAt: new Date(Date.now() - 1000)}});
    await openBrowserSession(email, 'Mozilla/5.0 (iPhone) Version/18.0 Safari/605.1');
    await openBrowserSession('list-other@example.test');
    const response = await list(current);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const fields = {id: expect.any(String), started: expect.any(String), expires: expect.any(String)};
    expect(await response.json()).toEqual({owner: (await readSession(current)).user.id, sessions: [
      {...fields, current: true, browser: 'Edge', platform: 'Windows'},
      {...fields, current: false, browser: 'Safari', platform: 'iOS'}
    ]});
    expect((await list(expired)).status).toBe(401);
    expect((await list('')).status).toBe(401);
  });

  it('keeps other customers isolated, rejects stale account forms and revokes an owned browser once', async () => {
    const email = 'session-end@example.test';
    const first = await openBrowserSession(email);
    const second = await openBrowserSession(email);
    const foreign = await openBrowserSession('end-other@example.test');
    const {owner, sessions} = await (await list(second)).json();
    const foreignList = await (await list(foreign)).json();
    expect((await end(first, foreignList.owner, foreignList.sessions[0].id)).status).toBe(409);
    expect(await (await end(first, owner, foreignList.sessions[0].id)).json()).toEqual({ended: false, signedOut: false});
    expect((await end('', owner, sessions[0].id)).status).toBe(401);
    const id = sessions[0].id;
    expect(await (await end(first, owner, id)).json()).toEqual({ended: true, signedOut: false});
    expect(await (await end(first, owner, id)).json()).toEqual({ended: false, signedOut: false});
    expect(await readSession(second)).toBeNull();
    expect((await list(second)).status).toBe(401);
    expect((await end(second, owner, sessions[1].id)).status).toBe(401);
    expect((await (await list(first)).json()).sessions).toHaveLength(1);
    expect((await list(foreign)).status).toBe(200);
  });

  it('signs out this browser, clears its cookie and leaves a second login active', async () => {
    const email = 'current-session@example.test';
    const first = await openBrowserSession(email);
    const second = await openBrowserSession(email);
    const {owner, sessions} = await (await list(first)).json();
    const result = await end(first, owner, sessions[0].id);
    expect(await result.json()).toEqual({ended: true, signedOut: true});
    expect(result.headers.getSetCookie().some(value => value.includes('session_token=;'))).toBe(true);
    expect(await readSession(first)).toBeNull();
    expect((await list(second)).status).toBe(200);
  });
});
