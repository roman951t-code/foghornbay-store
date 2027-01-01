import {createHash, generateKeyPairSync, randomUUID, sign} from 'node:crypto';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {previewOrigin as origin} from '@/env/origins';
import {parseServerEnv} from '@/env/schema';
import {authReturnUrls} from '@/lib/auth';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {temporaryDatabase} from './temporary-database';

vi.mock('server-only', () => ({}));
vi.mock('@netlify/functions', () => ({getContext: () => ({ip: '192.0.2.' + client})}));
vi.mock('@/server/auth/delivery', () => {throw new Error('Hosted sign-in and deletion must not load the inbox.');});
const {createHostedAuth} = await import('@/server/auth/create-auth');
const {editProfile, readProfile} = await import('@/server/account/profile');
const storage = temporaryDatabase(assertLocalDatabase(process.env.TEST_DATABASE_URL, 'test'));
const db = storage.db;
const env = parseServerEnv({...process.env, BETTER_AUTH_URL: origin,
  GOOGLE_CLIENT_ID: 'hosted.apps.example', GOOGLE_CLIENT_SECRET: 'fixture-provider'});
const auth = createHostedAuth(db, env, async () => {throw new Error('Unexpected delivery.');});
const callback = origin + '/api/auth/callback/google';
const {privateKey, publicKey} = generateKeyPairSync('rsa', {modulusLength: 2048});
const kid = 'hosted-fixture';
let client = 0;

beforeAll(() => storage.migrate());
beforeEach(() => {
  client++;
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected provider request.'); }));
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => storage.close());

function request(path: string, body?: Record<string, unknown>, cookie = '') {
  return auth.handler(new Request(origin + '/api/auth' + path, {
    method: body ? 'POST' : 'GET',
    headers: {origin, cookie, 'content-type': 'application/json', 'x-forwarded-for': '192.0.2.' + client},
    body: body ? JSON.stringify(body) : undefined
  }));
}

function cookies(response: Response) {
  return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
}

async function session(cookie: string) {
  return (await request('/get-session', undefined, cookie)).json();
}

async function start(path = '/en/checkout') {
  const response = await request('/sign-in/social', {provider: 'google', disableRedirect: true, ...authReturnUrls(origin + path)});
  expect(response.status).toBe(200);
  const url = new URL((await response.json()).url);
  expect(url.origin).toBe('https://accounts.google.com');
  const params = url.searchParams;
  expect(params.get('scope')?.split(' ').sort()).toEqual(['email', 'openid', 'profile']);
  expect(params.get('redirect_uri')).toBe(callback);
  expect(params.get('code_challenge_method')).toBe('S256');
  expect(params.get('nonce')).toBeTruthy();
  return {params, cookie: cookies(response), state: params.get('state')!};
}

function signedToken(claims: object, invalidSignature: boolean) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const jwt = encode({alg: 'RS256', kid, typ: 'JWT'}) + '.' + encode(claims);
  const signature = sign('RSA-SHA256', Buffer.from(jwt), privateKey);
  if (invalidSignature) signature[0] ^= 1;
  return jwt + '.' + signature.toString('base64url');
}

// Only the two HTTPS calls are stubbed. Better Auth performs state, PKCE, signature and session handling.
async function exchange(email: string, claims: object = {}, invalidSignature = false, path = '/en/checkout') {
  const {params, cookie, state} = await start(path);
  const code = randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const idToken = signedToken({iss: 'https://accounts.google.com', aud: env.GOOGLE_CLIENT_ID, sub: 'fixture-' + email,
    iat: now, exp: now + 300, nonce: params.get('nonce'), email, email_verified: true,
    name: 'Demo Customer', given_name: 'Demo', family_name: 'Customer', ...claims}, invalidSignature);
  const requests: Request[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const http = new Request(input, init);
    if (http.url === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({keys: [{...publicKey.export({format: 'jwk'}), kid, alg: 'RS256', use: 'sig'}]});
    }
    requests.push(http);
    return Response.json({access_token: 'provider-fixture', refresh_token: 'refresh-fixture',
      id_token: idToken, token_type: 'Bearer', expires_in: 300});
  });
  const returned = await request('/callback/google?' + new URLSearchParams({code, state}), undefined, cookie);
  expect(returned.headers.get('referrer-policy')).toBe('no-referrer');
  expect(returned.headers.get('cache-control')).toContain('no-store');
  expect(requests).toHaveLength(1);
  expect(requests[0].url).toBe('https://oauth2.googleapis.com/token');
  const grant = new URLSearchParams(await requests[0].text());
  expect(grant.get('code')).toBe(code);
  expect(grant.get('client_id')).toBe(env.GOOGLE_CLIENT_ID);
  expect(grant.get('client_secret')).toBe(env.GOOGLE_CLIENT_SECRET);
  expect(grant.get('redirect_uri')).toBe(callback);
  expect(createHash('sha256').update(grant.get('code_verifier')!).digest('base64url')).toBe(params.get('code_challenge'));
  return returned;
}

function expectRejected(response: Response, cancelled = false) {
  expect(response.status).toBe(302);
  const target = new URL(response.headers.get('location')!, origin);
  expect(target.origin).toBe(origin);
  expect(Object.fromEntries(target.searchParams)).toEqual(cancelled
    ? {authError: '1', error: 'access_denied'} : {authError: '1'});
  expect(cookies(response)).not.toContain('session_token');
}

describe('Hosted Google authentication', () => {
  it('preserves checkout, saved profile edits and explicit consent across sign-out and return', async () => {
    const email = 'hosted-checkout@example.com';
    const response = await exchange(email);
    expect(response.headers.get('location')).toBe('/en/checkout');
    const cookie = cookies(response);
    const {user} = await session(cookie);
    const profile = await readProfile(db, user.id);
    expect(profile).toMatchObject({emailVerified: true, contacts: {email}, names: {given: 'Demo', family: 'Customer'}});
    expect((await editProfile(db, user.id, {kind: 'names', revision: profile!.revision,
      names: {given: 'Edited', family: 'Shopper', middle: ''}})).status).toBe('saved');
    expect((await request('/sign-out', {}, cookie)).status).toBe(200);
    expect(await session(cookie)).toBeNull();
    const returned = await exchange(email, {}, false, '/checkout');
    expect(returned.headers.get('location')).toBe('/checkout');
    expect((await session(cookies(returned))).user.id).toBe(user.id);
    expect((await readProfile(db, user.id))?.names.given).toBe('Edited');
    expect(await db.account.findMany({where: {userId: user.id},
      select: {providerId: true, accessToken: true, refreshToken: true, idToken: true}}))
      .toEqual([{providerId: 'google', accessToken: null, refreshToken: null, idToken: null}]);
    expect(await db.newsletterPreference.count({where: {userId: user.id, subscribed: true}})).toBe(0);
  });

  it('requires a fresh session for the original owner and revokes all sessions on deletion', async () => {
    const email = 'hosted-delete@example.com';
    const stale = cookies(await exchange(email));
    const owner = (await session(stale)).user.id;
    await db.session.updateMany({where: {userId: owner}, data: {createdAt: new Date(0)}});
    expect((await request('/delete-store-account', {owner}, stale)).status).toBe(403);
    const other = cookies(await exchange('hosted-other@example.com'));
    expect((await request('/delete-store-account', {owner}, other)).status).toBe(409);
    const fresh = cookies(await exchange(email));
    expect((await request('/delete-store-account', {owner}, fresh)).status).toBe(200);
    for (const cookie of [fresh, stale]) expect(await session(cookie)).toBeNull();
    expect(await db.user.count({where: {id: owner}})).toBe(0);
    expect(await db.account.count({where: {userId: owner}})).toBe(0);
    expect(await session(other)).not.toBeNull();
  });

  it('keeps localized filters and fragments and rejects revoked or expired sessions', async () => {
    const email = 'sessions@example.com';
    const path = '/en/catalog?brand=alpha&brand=beta#main';
    const first = await exchange(email, {}, false, path);
    expect(first.headers.get('location')).toBe(path);
    const earlier = cookies(first);
    const current = cookies(await exchange(email));
    const list = await (await request('/account-sessions', undefined, current)).json();
    expect(list.sessions).toHaveLength(2);
    expect(list.sessions[0].current).toBe(true);
    const revoked = await request('/end-account-session', {owner: list.owner, id: list.sessions[1].id}, current);
    expect(await revoked.json()).toEqual({ended: true, signedOut: false});
    expect(await session(earlier)).toBeNull();
    expect((await session(current)).user.id).toBe(list.owner);
    await db.session.updateMany({where: {userId: list.owner}, data: {expiresAt: new Date(0)}});
    expect(await session(current)).toBeNull();
    expect((await request('/account-sessions', undefined, current)).status).toBe(401);
  });

  it.each([true, false])('links only when both mailboxes are verified (existing verified = %s)', async emailVerified => {
    const email = 'link-' + emailVerified + '@example.com';
    const user = await db.user.create({data: {id: randomUUID(), name: 'Existing', email, emailVerified}});
    const result = await exchange(email);
    if (emailVerified) {
      expect((await session(cookies(result))).user.id).toBe(user.id);
    } else {
      expectRejected(result);
    }
    expect(await db.account.count({where: {userId: user.id, providerId: 'google'}})).toBe(emailVerified ? 1 : 0);
    expect(await db.user.count({where: {email}})).toBe(1);
  });

  it('does not link a second subject by address or accept an unverified returning identity', async () => {
    const email = 'hosted-existing@example.com';
    const {user} = await session(cookies(await exchange(email)));
    expectRejected(await exchange(email, {sub: 'another-subject'}));
    expectRejected(await exchange(email, {email_verified: false}));
    expect(await db.account.count({where: {userId: user.id}})).toBe(1);
    expect(await db.session.count({where: {userId: user.id}})).toBe(1);
  });

  it.each([
    ['unverified', {email_verified: false}], ['audience', {aud: 'another.apps.example'}],
    ['issuer', {iss: 'https://issuer.example'}], ['expiry', {exp: 1}], ['subject', {sub: ''}],
    ['presenter', {azp: 'different.apps.example'}],
    ['nonce', {nonce: 'unrelated'}], ['signature', {}]
  ] as const)('rejects an invalid %s before provisioning', async (reason, claims) => {
    const email = reason + '@example.com';
    expectRejected(await exchange(email, claims, reason === 'signature'));
    expect(await db.user.count({where: {email}})).toBe(0);
  });

  it('rejects lost, expired and replayed state or a denied request without contacting Google', async () => {
    const missing = await request('/callback/google?code=missing-state');
    expectRejected(missing);
    expect(missing.headers.get('location')).toBe('/?authError=1');
    const {cookie, state} = await start();
    const query = '/callback/google?' + new URLSearchParams({state, code: 'synthetic'});
    expectRejected(await request(query));
    const row = await db.verification.findFirstOrThrow({where: {value: {contains: state}}});
    await db.verification.update({where: {id: row.id}, data: {value: JSON.stringify({...JSON.parse(row.value), expiresAt: 1})}});
    expectRejected(await request(query, undefined, cookie));
    const next = await start();
    const denied = await request('/callback/google?' + new URLSearchParams({
      state: next.state, error: 'access_denied', error_description: 'Provider-only detail'
    }), undefined, next.cookie);
    expectRejected(denied, true);
    expect(new URL(denied.headers.get('location')!, origin).pathname).toBe('/en/checkout');
    expectRejected(await request('/callback/google?' + new URLSearchParams({state: next.state, code: 'replayed'}),
      undefined, next.cookie));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('recovers from a timed out token request without issuing a session', async () => {
    const {cookie, state} = await start();
    const timeout = vi.fn(async () => { throw new DOMException('Timed out', 'TimeoutError'); });
    vi.stubGlobal('fetch', timeout);
    expectRejected(await request('/callback/google?' + new URLSearchParams({state, code: 'timeout'}), undefined, cookie));
    expect(timeout).toHaveBeenCalledOnce();
    expect(timeout).toHaveBeenCalledWith('https://oauth2.googleapis.com/token', expect.objectContaining({signal: expect.any(AbortSignal)}));
  });
});
