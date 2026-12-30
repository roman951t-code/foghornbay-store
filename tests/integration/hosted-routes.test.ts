import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {previewOrigin, productionOrigin} from '@/env/origins';
import {parseServerEnv} from '@/env/schema';
import {authReturnUrls} from '@/lib/auth';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {temporaryDatabase} from './temporary-database';

vi.mock('server-only', () => ({}));
vi.mock('@netlify/functions', () => ({getContext: () => ({ip: '192.0.2.' + client})}));
vi.mock('next/headers', () => ({headers: async () => new Headers()}));
vi.mock('@/env/runtime', () => ({deployment: {stage: 'production', origin: productionOrigin}}));
vi.mock('@/env/server', () => ({getServerEnv: () => env}));
vi.mock('@/server/db', () => ({getDatabase: () => db}));
vi.mock('@/server/auth/delivery', () => {throw new Error('Local delivery must stay unloaded.');});

const storage = temporaryDatabase(assertLocalDatabase(process.env.TEST_DATABASE_URL, 'test'));
const db = storage.db;
const env = parseServerEnv({...process.env, BETTER_AUTH_URL: productionOrigin,
  EMAIL_PROVIDER: 'resend', EMAIL_FROM: 'Demo <sender@auth.example.org>', RESEND_API_KEY: 'fixture-only',
  GOOGLE_CLIENT_ID: 'store.apps.example', GOOGLE_CLIENT_SECRET: 'fixture-provider'});
const {GET, POST} = await import('@/app/api/auth/[...all]/route');
const {readDocumentSession} = await import('@/app/actions/store-auth');
const {createHostedAuth, createStoreAuth} = await import('@/server/auth/create-auth');
const signIn = {provider: 'google', disableRedirect: true, ...authReturnUrls(productionOrigin + '/en/catalog?sort=price#top')};
let client = 0;

const http = vi.fn<typeof fetch>(async () => Response.json({id: 'accepted'}));
beforeAll(async () => {
  vi.stubGlobal('fetch', http);
  await storage.migrate();
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await storage.close();
});

function post(path: string, body: object, origin = productionOrigin) {
  return POST(new Request(productionOrigin + '/api/auth/' + path, {
    method: 'POST', headers: {origin, 'content-type': 'application/json', 'x-forwarded-for': '192.0.2.' + ++client},
    body: JSON.stringify(body)
  }));
}

describe('production authentication through the Next handlers', () => {
  it('reports the server policy to static documents and fails closed on mixed profiles', async () => {
    expect(await readDocumentSession()).toEqual({session: {status: 'guest'},
      features: {hosted: true, google: true, localEmail: false}});
    expect(() => createHostedAuth(db, {...env, GOOGLE_CLIENT_SECRET: undefined}, vi.fn())).toThrow('Google');
    expect(() => createHostedAuth(db, {...env, BETTER_AUTH_URL: 'http://localhost:3000'}, vi.fn())).toThrow('origin');
    expect(() => createStoreAuth(db, env, vi.fn(), vi.fn())).toThrow('Local sign-in');
  });

  it('rejects local methods and unsupported account changes before creating any state', async () => {
    const body = {email: 'test@example.com', password: 'fixture-password', phoneNumber: '+14155550123', name: 'Demo',
      type: 'sign-in', provider: 'google', code: '123456', otp: '123456'};
    for (const path of ['email-otp/change-email', 'email-otp/request-email-change', 'request-password-reset',
      'reset-password', 'change-password', 'set-password', 'phone-number/send-otp', 'phone-number/verify', 'sign-in/phone-number',
      'link-social', 'unlink-account', 'change-email', 'update-user', 'delete-user', 'get-access-token', 'refresh-token',
      'callback/google', 'future-provider']) {
      const result = await post(path, body);
      expect(result.status, path).toBe(404);
      expect(result.headers.get('cache-control')).toContain('no-store');
      expect(result.headers.has('set-cookie')).toBe(false);
    }
    for (const path of ['verify-email', 'callback/other', 'list-accounts', 'list-sessions', 'account-info', 'sign-in/social']) {
      expect((await GET(new Request(productionOrigin + '/api/auth/' + path))).status).toBe(404);
    }
    expect(await db.user.count()).toBe(0);
    expect(await db.account.count()).toBe(0);
    expect(await db.session.count()).toBe(0);
    expect(await db.verification.count()).toBe(0);
  });

  it('requires a same-origin Google redirect with fixed scopes and storefront return URLs', async () => {
    for (const origin of ['', previewOrigin, 'https://other.example']) {
      expect((await post('sign-in/social', signIn, origin)).status).toBe(403);
    }
    for (const changes of [{provider: 'github'}, {scopes: ['additional-scope']}, {additionalParams: {prompt: 'consent'}},
      {idToken: {token: 'unused'}}, {additionalData: {test: true}}, {newUserCallbackURL: '/other'}, {disableRedirect: false},
      {callbackURL: '/api/auth/get-session'}, {callbackURL: '//other.example'}, {callbackURL: 'https://other.example/'},
      {errorCallbackURL: previewOrigin + '/?authError=1'}]) {
      const result = await post('sign-in/social', {...signIn, ...changes});
      expect([400, 403]).toContain(result.status);
    }
    expect(await db.verification.count()).toBe(0);
    const start = await post('sign-in/social', signIn);
    expect(start.status).toBe(200);
    expect(start.headers.get('cache-control')).toContain('no-store');
    const url = new URL((await start.json()).url);
    expect(url.searchParams.get('redirect_uri')).toBe(productionOrigin + '/api/auth/callback/google');
    expect(url.searchParams.get('scope')?.split(' ').sort()).toEqual(['email', 'openid', 'profile']);
  });

  it('delivers a sign-in code through the hosted SDK and returns only a session cookie on confirmation', async () => {
    const email = 'hosted-route@example.org';
    const path = 'email-otp/send-verification-otp';
    expect((await post(path, {email, type: 'sign-in'}, previewOrigin)).status).toBe(403);
    expect((await post(path, {email, type: 'change-email'})).ok).toBe(false);
    expect(http).not.toHaveBeenCalled();
    const issued = await post(path, {email, type: 'sign-in'});
    expect(issued.status).toBe(200);
    expect(http).toHaveBeenCalledTimes(1);
    const delivery = new Request(...http.mock.lastCall!);
    expect(delivery.url).toBe('https://api.resend.com/emails');
    const message = await delivery.json();
    expect(message.to).toBe(email);
    const otp = message.text.match(/\b\d{6}\b/)?.[0];
    expect(otp).toBeTruthy();
    expect(await issued.text()).not.toContain(otp);
    const response = await post('sign-in/email-otp', {email, otp});
    expect(await response.json()).toEqual({status: true});
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    // Inspect attributes only. Keep the cookie value out of assertion output.
    const attributes = response.headers.getSetCookie().find(value => value.includes('session_token='))
      ?.split(';').slice(1).map(value => value.trim().toLowerCase()) ?? [];
    expect(attributes).toEqual(expect.arrayContaining(['secure', 'httponly', 'path=/', 'samesite=lax']));
    expect(attributes.some(value => value.startsWith('domain='))).toBe(false);
    expect(attributes.some(value => /^max-age=[1-9]\d*$/.test(value))).toBe(true);
    expect(await db.user.findUnique({where: {email}})).toMatchObject({emailVerified: true});
  });
});
