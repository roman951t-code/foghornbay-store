import {randomUUID} from 'node:crypto';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {previewOrigin as origin} from '@/env/origins';
import {parseServerEnv} from '@/env/schema';
import type {DeliverCode} from '@/server/auth/delivery';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {temporaryDatabase} from './temporary-database';

vi.mock('server-only', () => ({}));
vi.mock('@netlify/functions', () => ({getContext: () => ({ip: '192.0.2.' + client})}));
vi.mock('@/env/runtime', () => ({deployment: {stage: 'preview', origin}}));
vi.mock('@/server/auth/delivery', () => {throw new Error('Simulated codes must not load delivery adapters.');});
const {createHostedAuth} = await import('@/server/auth/create-auth');
const {readProfile} = await import('@/server/account/profile');
const {getNewsletterState, setNewsletterPreference} = await import('@/server/account/newsletter');
const {savedIds, updateWishlist} = await import('@/server/wishlist/items');
const storage = temporaryDatabase(assertLocalDatabase(process.env.TEST_DATABASE_URL, 'test'));
const db = storage.db;
const deliver = vi.fn<DeliverCode>(async () => {throw new Error('No mail or SMS expected.');});
const auth = createHostedAuth(db, parseServerEnv({...process.env, BETTER_AUTH_URL: origin,
  GOOGLE_CLIENT_ID: 'hosted.apps.example', GOOGLE_CLIENT_SECRET: 'fixture-provider'}), deliver);
const externalRequest = vi.fn(async () => {throw new Error('Unexpected external request.');});
let client = 0;

beforeAll(() => storage.migrate());
beforeEach(() => {
  client++;
  vi.stubGlobal('fetch', externalRequest);
});
afterEach(() => {
  vi.unstubAllGlobals();
  expect(externalRequest).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
});
afterAll(() => storage.close());

type Contact = {channel: 'phone'; destination: string};
const challenge = {identifier: {startsWith: 'store-demo:'}};

// Each jar represents a separate shopper even when the simulated contact and IP match.
function browser() {
  const jar = new Map<string, string>();
  async function request(path: string, body?: Record<string, unknown>) {
    const cookie = [...jar].map(([name, value]) => name + '=' + value).join('; ');
    const response = await auth.handler(new Request(origin + '/api/auth' + path, {
      method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
      headers: {origin, cookie, 'content-type': 'application/json', 'x-forwarded-for': '192.0.2.' + client}
    }));
    for (const entry of response.headers.getSetCookie()) {
      const pair = entry.split(';')[0];
      const name = pair.slice(0, pair.indexOf('='));
      const value = pair.slice(name.length + 1);
      if (value && !/max-age=0/i.test(entry)) jar.set(name, value);
      else jar.delete(name);
    }
    return response;
  }
  async function start(contact: Contact): Promise<string> {
    const response = await request('/demo/request-code', contact);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const attributes = response.headers.getSetCookie().find(value => value.startsWith('__Host-foghorn-demo='))
      ?.split(';').slice(1).map(part => part.trim().toLowerCase()) ?? [];
    expect(attributes).toEqual(expect.arrayContaining(['max-age=604800', 'secure', 'httponly', 'path=/', 'samesite=lax']));
    expect(attributes.some(part => part.startsWith('domain='))).toBe(false);
    const result = await response.json();
    expect(result).toEqual({demoCode: expect.stringMatching(/^\d{6}$/)});
    return result.demoCode;
  }
  function confirm(contact: Contact, code: string, name?: string) {
    return request('/demo/confirm-code', {...contact, code, name});
  }
  async function session() {
    return (await request('/get-session')).json();
  }
  return {request, start, confirm, session};
}

async function newestChallenge(contact: Contact, shopper: ReturnType<typeof browser>) {
  const previous = await db.verification.findMany({where: challenge, select: {id: true}});
  const code = await shopper.start(contact);
  const rows = await db.verification.findMany({where: {...challenge, id: {notIn: previous.map(row => row.id)}}});
  expect(rows).toHaveLength(1);
  const [row] = rows;
  expect(row.identifier).not.toContain(contact.destination);
  expect(row.value).not.toContain(contact.destination);
  expect(row.value).not.toBe(code);
  return {code, id: row.id};
}

function expectRejected(response: Response) {
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(response.status).toBeLessThan(500);
  expect(response.headers.get('cache-control')).toContain('no-store');
}

describe('browser-bound simulated phone sign-in', () => {
  it('rejects requests and confirmations for a simulated email without issuing a code', async () => {
    const shopper = browser();
    const email = {channel: 'email', destination: 'shopper@example.com'};
    const before = await db.verification.count({where: challenge});
    for (const response of [await shopper.request('/demo/request-code', email),
      await shopper.request('/demo/confirm-code', {...email, code: '000000'})]) {
      expectRejected(response);
      expect(await response.text()).not.toContain('demoCode');
    }
    expect(await shopper.session()).toBeNull();
    expect(await db.verification.count({where: challenge})).toBe(before);
    expect(await db.user.count({where: {email: email.destination}})).toBe(0);
  });

  it('reports malformed numbers without creating a browser binding', async () => {
    const result = await browser().request('/demo/request-code', {channel: 'phone', destination: '123'});
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({code: 'INVALID_PHONE_NUMBER'});
    expect(result.headers.has('set-cookie')).toBe(false);
  });

  it('normalizes the phone, preserves only that browser’s account and keeps consent off', async () => {
    const shopper = browser(), other = browser();
    const contact = {channel: 'phone', destination: '+380670000001'} as const;
    const code = await shopper.start({channel: 'phone', destination: '067 000-00-01'});
    expect(await shopper.session()).toBeNull();
    expect((await shopper.request('/demo/request-code', contact)).status).toBe(429);
    expectRejected(await other.confirm(contact, code));
    expect(await other.session()).toBeNull();
    const result = await shopper.confirm(contact, code, 'Demo customer');
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({status: true});
    const {user} = await shopper.session();
    expect(user.name).toBe('Demo customer');
    expect(await readProfile(db, user.id)).toMatchObject({
      contacts: {phone: contact.destination}, email: '', emailVerified: false, phoneVerified: false
    });
    expect(await getNewsletterState(db, user.id)).toMatchObject({email: '', verified: false, subscribed: false});
    await expect(setNewsletterPreference(db, user.id, true)).rejects.toThrow('Verify');
    expect((await shopper.request('/sign-out', {})).status).toBe(200);
    expect(await shopper.session()).toBeNull();
    expectRejected(await shopper.confirm(contact, code));
    expect(await shopper.session()).toBeNull();
    expect((await shopper.confirm(contact, await shopper.start(contact), 'New name')).status).toBe(200);
    expect((await shopper.session()).user).toMatchObject({id: user.id, name: user.name});
    expect((await other.confirm(contact, await other.start(contact))).status).toBe(200);
    expect((await other.session()).user.id).not.toBe(user.id);
  });

  it('keeps sessions and saved items separate through sign-out and deletion with the same demo number', async () => {
    const contact = {channel: 'phone', destination: '+12025550123'} as const;
    const a = browser(), b = browser();
    async function signIn(shopper: ReturnType<typeof browser>) {
      const code = await shopper.start(contact);
      expect(await shopper.session()).toBeNull();
      expect((await shopper.confirm(contact, code)).status).toBe(200);
      const {user} = await shopper.session();
      const response = await shopper.request('/account-sessions');
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(await response.json()).toMatchObject({owner: user.id, sessions: [{current: true}]});
      return user.id as string;
    }
    const first = await signIn(a);
    const product = await db.product.create({data: {
      slug: 'test-radio', primaryCategory: {create: {slugUk: 'audio', slugEn: 'audio'}},
      translations: {create: {locale: 'en', name: 'Radio', description: 'Test radio'}},
      variants: {create: {sku: 'test-radio', stock: 1, priceUsdCents: 100}}
    }, include: {variants: true}});
    await db.product.update({where: {id: product.id}, data: {status: 'PUBLISHED', defaultVariantId: product.variants[0].id}});
    expect(await updateWishlist(db, first, [product.id], [], 'en')).toEqual([product.id]);
    const second = await signIn(b);
    expect(second).not.toBe(first);
    expect(await savedIds(db, second)).toEqual([]);
    expect((await a.request('/sign-out', {})).status).toBe(200);
    expect(await signIn(a)).toBe(first);
    expect(await savedIds(db, first)).toEqual([product.id]);

    expect((await a.request('/delete-store-account', {owner: first})).status).toBe(200);
    expect(await a.session()).toBeNull();
    expect(await db.wishlistItem.count({where: {productId: product.id}})).toBe(0);
    expect((await b.session()).user.id).toBe(second);
    expect(await updateWishlist(db, second, [product.id], [], 'en')).toEqual([product.id]);
    expect((await b.request('/delete-store-account', {owner: second})).status).toBe(200);
    expect(await b.session()).toBeNull();
    expect(await db.user.count({where: {id: {in: [first, second]}}})).toBe(0);
    expect(await db.wishlistItem.count({where: {productId: product.id}})).toBe(0);
  });

  it('cannot claim or link an existing identity by entering the same phone number', async () => {
    const contact = {channel: 'phone', destination: '+380670000003'} as const;
    const id = randomUUID();
    await db.user.create({data: {id, name: 'Google shopper', email: 'existing-google@example.com', emailVerified: true,
      phoneNumber: contact.destination, phoneNumberVerified: true,
      accounts: {create: {id: randomUUID(), providerId: 'google', accountId: randomUUID()}}}});
    const shopper = browser();
    const code = await shopper.start(contact);
    expect((await shopper.confirm(contact, code)).status).toBe(200);
    const {user} = await shopper.session();
    expect(user.id).not.toBe(id);
    const demo = await db.user.findUniqueOrThrow({where: {id: user.id}});
    expect(demo.emailVerified).toBe(false);
    expect(demo.phoneNumber).toBeNull();
    expect((await shopper.request('/link-social', {provider: 'google'})).status).toBe(404);
    expect(await db.account.count({where: {providerId: 'google', userId: user.id}})).toBe(0);
    expect(await db.user.findUniqueOrThrow({where: {phoneNumber: contact.destination}})).toMatchObject({id, phoneNumberVerified: true});
    expect(await db.session.count({where: {userId: id}})).toBe(0);
  });

  it('rejects expired codes and stops accepting a challenge after three incorrect attempts', async () => {
    const shopper = browser();
    const contact = {channel: 'phone', destination: '+380670000004'} as const;
    const {code, id} = await newestChallenge(contact, shopper);
    await db.verification.update({where: {id}, data: {expiresAt: new Date(0)}});
    expectRejected(await shopper.confirm(contact, code));
    const phone = {channel: 'phone', destination: '+380670000002'} as const;
    const valid = await shopper.start(phone);
    const invalid = valid === '000000' ? '111111' : '000000';
    for (const attempt of [invalid, invalid, invalid, valid]) expectRejected(await shopper.confirm(phone, attempt));
    expect(await shopper.session()).toBeNull();
  });

  it('allows a resend after cooldown and accepts only the current code for the matching contact', async () => {
    const shopper = browser();
    const contact = {channel: 'phone', destination: '+380670000005'} as const;
    const {code, id} = await newestChallenge(contact, shopper);
    await db.verification.update({where: {id}, data: {createdAt: new Date(Date.now() - 31_000)}});
    const replacement = await shopper.start(contact);
    if (code !== replacement) expectRejected(await shopper.confirm(contact, code));
    expectRejected(await shopper.confirm({...contact, destination: '+380670000006'}, replacement));
    expect(await shopper.session()).toBeNull();
    expect((await shopper.confirm(contact, replacement)).status).toBe(200);
  });

  it('consumes a challenge once under simultaneous confirmation', async () => {
    const shopper = browser();
    const contact = {channel: 'phone', destination: '+380670000007'} as const;
    const code = await shopper.start(contact);
    const results = await Promise.all([shopper.confirm(contact, code), shopper.confirm(contact, code)]);
    expect(results.filter(response => response.ok)).toHaveLength(1);
    expect(results.some(response => response.status >= 400 && response.status < 500)).toBe(true);
    const {user} = await shopper.session();
    expect(await db.session.count({where: {userId: user.id}})).toBe(1);
    expect(await db.customer.count({where: {orderPhone: contact.destination}})).toBe(1);
  });
});
