import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {previewOrigin as origin} from '@/env/origins';
import {parseServerEnv} from '@/env/schema';
import type {AuthMessage} from '@/server/auth/delivery';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {temporaryDatabase} from './temporary-database';

vi.mock('server-only', () => ({}));
vi.mock('@netlify/functions', () => ({getContext: () => ({ip: '192.0.2.' + client})}));
vi.mock('@/server/auth/delivery', () => {throw new Error('Hosted email must not initialize the local inbox.');});
const {createHostedAuth} = await import('@/server/auth/create-auth');
const {readProfile} = await import('@/server/account/profile');
const storage = temporaryDatabase(assertLocalDatabase(process.env.TEST_DATABASE_URL, 'test'));
const db = storage.db;
const outbox: AuthMessage[] = [];
const auth = createHostedAuth(db, parseServerEnv({...process.env, BETTER_AUTH_URL: origin,
  GOOGLE_CLIENT_ID: 'hosted.apps.example', GOOGLE_CLIENT_SECRET: 'fixture-provider'}), async message => {outbox.push(message);});
let client = 0;

beforeAll(() => storage.migrate());
beforeEach(async () => {
  await db.requestWindow.deleteMany();
  client++;
  outbox.length = 0;
  vi.stubGlobal('fetch', vi.fn(async () => {throw new Error('Unexpected external request.');}));
});
afterEach(() => {
  try {expect(fetch).not.toHaveBeenCalled();} finally {vi.unstubAllGlobals();}
});
afterAll(() => storage.close());

async function request(path: string, body?: Record<string, unknown>, cookie = '') {
  const response = await auth.handler(new Request(origin + '/api/auth' + path, {
    method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
    headers: {origin, cookie, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin',
      'x-store-locale': 'en', 'x-forwarded-for': '192.0.2.' + client}
  }));
  expect(response.headers.get('cache-control')).toContain('no-store');
  return response;
}

async function delivered(response: Response, to: string, purpose: string) {
  expect(response.status).toBe(200);
  expect(outbox).toHaveLength(1);
  const message = outbox.pop()!;
  expect(message).toMatchObject({channel: 'email', to, purpose, locale: 'en', code: expect.stringMatching(/^\d{6}$/)});
  const body = await response.text();
  expect(body).not.toMatch(/"(?:devOtp|demoCode|otp|code)"/);
  expect(body).not.toContain(JSON.stringify(message.code));
  expect(response.headers.has('location')).toBe(false);
  return message.code;
}

function cookie(response: Response) {
  const token = response.headers.getSetCookie().find(entry => entry.includes('session_token='));
  expect(token).toMatch(/; HttpOnly/i);
  expect(token).toMatch(/; Secure/i);
  return token!.split(';')[0];
}

async function session(value: string) {
  return (await request('/get-session', undefined, value)).json();
}

describe('hosted email authentication', () => {
  it('creates a verified customer only after the first successful mailbox sign-in', async () => {
    const email = 'first-login@example.com';
    const sent = await request('/email-otp/send-verification-otp', {email, type: 'sign-in'});
    const otp = await delivered(sent, email, 'sign-in');
    const wrong = otp === '123456' ? '000000' : '123456';
    expect((await request('/sign-in/email-otp', {email, otp: wrong})).status).toBe(400);
    expect(await db.user.count({where: {email}})).toBe(0);
    const login = await request('/sign-in/email-otp', {email, otp});
    expect(login.status).toBe(200);
    expect(await login.json()).toEqual({status: true});
    const {user} = await session(cookie(login));
    expect(await readProfile(db, user.id)).toMatchObject({email, emailVerified: true, contacts: {email}});
    expect((await request('/sign-in/email-otp', {email, otp})).status).toBe(400);
    expect(await db.session.count({where: {userId: user.id}})).toBe(1);
  });

  it('verifies password registration, then invalidates every session on password reset', async () => {
    const email = 'registration@example.com';
    const password = 'fixture-password';
    const signup = await request('/sign-up/email', {email, password, name: 'Demo Shopper'});
    const otp = await delivered(signup, email, 'email-verification');
    expect((await request('/sign-in/email', {email, password})).status).toBe(403);
    const verified = cookie(await request('/email-otp/verify-email', {email, otp}));
    const signedIn = cookie(await request('/sign-in/email', {email, password}));
    const before = await session(signedIn);
    expect((await session(verified)).user.id).toBe(before.user.id);
    const reset = await delivered(await request('/email-otp/request-password-reset', {email}), email, 'forget-password');
    const replacement = {email, password: 'replacement-fixture-password'};
    expect((await request('/email-otp/reset-password', {...replacement, otp: reset})).status).toBe(200);
    for (const active of [verified, signedIn]) expect(await session(active)).toBeNull();
    client++; // Exercise both passwords from a fresh client within the sign-in rate limit.
    expect((await request('/sign-in/email', {email, password})).status).toBe(401);
    const fresh = cookie(await request('/sign-in/email', replacement));
    expect((await session(fresh)).user.id).toBe(before.user.id);
  });

  it('uses a real mailbox challenge after the browser-bound profile phone step', async () => {
    const previous = 'old-contact@example.test', email = 'changed-contact@example.test';
    const registration = await request('/sign-up/email', {email: previous, name: 'Buyer', password: 'fixture-password'});
    const otp = await delivered(registration, previous, 'email-verification');
    const active = cookie(await request('/email-otp/verify-email', {email: previous, otp}));
    const {user: {id: owner}} = await session(active);
    const before = (await readProfile(db, owner))!;
    const change = {owner, revision: before.contactRevision.email, email};
    const code = await delivered(await request('/profile/request-email', change, active), email, 'change-email');
    expect((await request('/profile/confirm-contact', {...change, code}, active)).status).toBe(200);
    const oldPhone = '+14155550204', phone = '+14155550205';
    const bind = {owner, phone: oldPhone, revision: before.contactRevision.phone};
    const start = await request('/profile/request-phone', bind, active);
    const browser = start.headers.getSetCookie().find(s => s.startsWith('__Host-foghorn-demo='))!.split(';')[0];
    const proof = (await start.json()).demoCode;
    expect((await request('/profile/confirm-contact', {...bind, code: proof}, active)).ok).toBe(false);
    expect((await request('/profile/confirm-contact', {...bind, code: proof}, active + '; ' + browser)).status).toBe(200);
    const changePhone = {owner, phone, revision: (await readProfile(db, owner))!.contactRevision.phone};
    const jar = active + '; ' + browser;
    const next = await request('/profile/request-phone', changePhone, jar);
    expect((await request('/profile/confirm-contact', {...changePhone, code: (await next.json()).demoCode}, jar)).status).toBe(200);
    const profile = (await readProfile(db, owner))!;
    expect(profile).toMatchObject({email, phone: '', phoneVerified: false, contacts: {email, phone}});
    await request('/sign-out', {}, active);
    const oldContact = {channel: 'phone', destination: oldPhone};
    const previousCode = await request('/demo/request-code', oldContact, browser);
    const unrelated = await request('/demo/confirm-code', {...oldContact, code: (await previousCode.json()).demoCode}, browser);
    expect((await session(cookie(unrelated))).user.id).not.toBe(owner);
    expect(outbox).toHaveLength(0);
    const contact = {channel: 'phone', destination: phone};
    expect((await request('/demo/resend-email', contact, browser)).ok).toBe(false);
    const first = await request('/demo/request-code', contact, browser);
    const demoCode = (await first.json()).demoCode;
    const step = await request('/demo/confirm-code', {...contact, code: demoCode}, browser);
    expect(step.status).toBe(200);
    expect(await step.clone().json()).toEqual({requiresEmail: true});
    const mailbox = await delivered(step, email, 'sign-in');
    expect(await session(browser)).toBeNull();
    expect((await request('/demo/resend-email', contact, browser)).status).toBe(429);
    expect(outbox).toHaveLength(0);
    const verify = (value: string, jar = browser) => request('/demo/confirm-email', {...contact, code: value}, jar);
    expect((await verify(mailbox, '')).ok).toBe(false);
    expect((await verify(mailbox === '111111' ? '222222' : '111111')).ok).toBe(false);
    const login = await verify(mailbox);
    expect(login.status).toBe(200);
    expect((await session(cookie(login))).user.id).toBe(owner);
    expect((await verify(mailbox)).ok).toBe(false);
  });

  it.each(['phone', 'demo'])('never sends mail to an internal %s identity', async kind => {
    const email = 'internal@' + kind + '.store.invalid';
    for (const path of ['/sign-up/email', '/email-otp/send-verification-otp', '/email-otp/request-password-reset']) {
      const body = path === '/sign-up/email' ? {email, name: 'Demo', password: 'fixture-password'} :
        path.endsWith('send-verification-otp') ? {email, type: 'sign-in'} : {email};
      const response = await request(path, body);
      expect(response.status).toBe(400);
      expect(response.headers.has('set-cookie')).toBe(false);
    }
    expect(outbox).toHaveLength(0);
    expect(await db.user.count({where: {email}})).toBe(0);
    expect(await db.verification.count({where: {identifier: {contains: email}}})).toBe(0);
  });
});
