import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import type {StoreSession} from '@/lib/auth';
import {newsletterChallengeId} from '@/lib/newsletter';
import type {DeliverCode} from '@/server/auth/delivery';
import {basket, buyer, db, pricedQuote, receiptData, setupCommerce, teardownCommerce} from './commerce-fixture';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({revalidatePath: vi.fn()}));
vi.mock('@/server/db', () => ({getDatabase: () => db}));
vi.mock('@/server/auth/store-session', () => ({readStoreAuth: async () => ({session})}));
const {getRecentlyViewed, recordProductView, clearProductViews, historyLimit} = await import('@/server/account/recently-viewed');
const {changeSubscription, readSubscription, clearHistory, trackVisit} = await import('@/app/actions/account-preferences');
const {verifyNewsletterEmail} = await import('@/server/account/newsletter');

const {GET: readHome} = await import('@/app/api/account/home/route');
const {checkLimit, perMinute} = await import('@/server/limits/store');

let session: StoreSession = {status: 'guest'};
let primaryCategoryId: string;
beforeAll(async () => {
  await setupCommerce();
  primaryCategoryId = (await db.category.findFirstOrThrow()).id;
}, 30000);
afterAll(teardownCommerce);

async function product() {
  const slug = 'view-' + randomUUID();
  const item = await db.product.create({data: {slug, primaryCategoryId,
    translations: {create: (['en', 'uk'] as const).map(locale => ({locale, name: locale + slug, description: slug}))},
    variants: {create: {sku: slug, stock: 1, priceUsdCents: 150, options: {}}}
  }, include: {variants: true}});
  await db.product.update({where: {id: item.id}, data: {status: 'PUBLISHED', defaultVariantId: item.variants[0].id}});
  return item.id;
}

function signIn(id: string) {
  session = {status: 'authenticated', user: {id, name: 'Demo'}, expiresAt: '2100-01-01T00:00:00Z'};
}

describe('account viewing history', () => {
  it('moves a repeat visit to the front across locales and returns current localized product cards', async () => {
    const {userId} = await buyer();
    const [first, second] = await Promise.all([product(), product()]);
    signIn(userId);
    for (const [id, locale] of [[first, 'en'], [second, 'en'], [first, 'uk']]) await trackVisit(userId, id, locale);
    await db.productVariant.updateMany({where: {productId: first}, data: {priceUsdCents: 210}});
    const {products} = await getRecentlyViewed(db, userId, 'en');
    expect(products.map(p => p.id)).toEqual([first, second]);
    expect(products[0]).toMatchObject({price: {currency: 'USD', minor: '210'}});
    expect((await getRecentlyViewed(db, userId, 'uk')).products[0].name).toMatch(/^uk/);
  });

  it('excludes unavailable translations and unpublished products, and can clear a fully hidden history', async () => {
    const {userId} = await buyer();
    const id = await product();
    await db.productTranslation.delete({where: {productId_locale: {productId: id, locale: 'en'}}});
    await recordProductView(db, userId, id, 'en');
    expect(await getRecentlyViewed(db, userId, 'en')).toEqual({hasHistory: false, products: []});
    await recordProductView(db, userId, id, 'uk');
    await db.product.update({where: {id}, data: {status: 'DRAFT'}});
    expect(await getRecentlyViewed(db, userId, 'uk')).toEqual({hasHistory: true, products: []});
    await clearProductViews(db, userId);
    await recordProductView(db, userId, id, 'uk');
    expect(await getRecentlyViewed(db, userId, 'uk')).toEqual({hasHistory: false, products: []});
  });

  it('retains the newest 32 across simultaneous visits and serializes clear with a visit', async () => {
    const {userId} = await buyer();
    const ids: string[] = [];
    for (let i = 0; i < historyLimit + 2; i++) ids.push(await product());
    for (const id of ids.slice(0, historyLimit)) await recordProductView(db, userId, id, 'en');
    await Promise.all(ids.slice(historyLimit).map(id => recordProductView(db, userId, id, 'en')));
    const {products} = await getRecentlyViewed(db, userId, 'en');
    expect(products.map(p => p.id).sort()).toEqual(ids.slice(2).sort());
    expect(await db.recentlyViewedProduct.count({where: {userId}})).toBe(historyLimit);
    await Promise.all([recordProductView(db, userId, ids[0], 'en'), clearProductViews(db, userId)]);
    const remaining = await db.recentlyViewedProduct.findMany({where: {userId}});
    expect(remaining.length).toBeLessThanOrEqual(1);
    expect(remaining.every(row => row.productId === ids[0])).toBe(true);
  });
});

describe('newsletter and account ownership', () => {
  it('clears legacy unverified opt-ins and preserves verified preferences when the migration is repeated', async () => {
    const unverified = await buyer(), verified = await buyer();
    await db.user.update({where: {id: verified.userId}, data: {emailVerified: true}});
    await db.newsletterPreference.createMany({data: [unverified, verified].map(({userId}) => ({userId, subscribed: true}))});
    const sql = await readFile('prisma/migrations/20261211000100_verified_newsletter/migration.sql', 'utf8');
    expect(await db.$executeRawUnsafe(sql)).toBe(1);
    expect(await db.$executeRawUnsafe(sql)).toBe(0);
    expect((await db.newsletterPreference.findUniqueOrThrow({where: {userId: verified.userId}})).subscribed).toBe(true);
    expect((await db.newsletterPreference.findUniqueOrThrow({where: {userId: unverified.userId}})).subscribed).toBe(false);
  });
  const deliver = vi.fn<DeliverCode>(async () => {});
  const verify = (id: string, email: string, code: string | null = null) =>
    verifyNewsletterEmail(db, id, email, code, 'en', 'local-fixture-key', deliver);
  it('binds an expiring code to the current owner and address, limits resends and requires separate consent', async () => {
    const a = await buyer(), b = await buyer();
    expect(await verify(a.userId, b.email)).toMatchObject({status: 'unavailable'});
    expect(await verify(a.userId, a.email)).toEqual({status: 'sent'});
    const code = deliver.mock.calls.at(-1)![0].code;
    expect(await verify(a.userId, a.email)).toMatchObject({status: 'wait'});
    expect(await verify(b.userId, b.email, code)).toEqual({status: 'expired'});
    const badCode = (Number(code) === 0 ? 1 : 0).toString().padStart(6, '0');
    for (const status of ['invalid', 'invalid', 'attempts']) expect(await verify(a.userId, a.email, badCode)).toEqual({status});
    expect(await verify(a.userId, a.email, code)).toEqual({status: 'attempts'});
    const where = {id: newsletterChallengeId(a.userId)};
    await db.verification.update({where, data: {createdAt: new Date(0), expiresAt: new Date(1)}});
    expect(await verify(a.userId, a.email, code)).toEqual({status: 'expired'});
    expect(await verify(a.userId, a.email)).toEqual({status: 'sent'});
    const fresh = deliver.mock.calls.at(-1)![0].code;
    const results = await Promise.all([verify(a.userId, a.email, fresh), verify(a.userId, a.email, fresh)]);
    expect(results.map(r => r.status).sort()).toEqual(['unavailable', 'verified']);
    signIn(a.userId);
    expect(await readSubscription(a.userId)).toEqual({email: a.email, verified: true, subscribed: false});
    expect(await db.newsletterPreference.count({where: {userId: a.userId}})).toBe(0);
  });

  it('keeps a claimed address on its original account and allows a phone account to verify a new mailbox', async () => {
    const a = await buyer(), b = await buyer();
    await db.user.update({where: {id: a.userId}, data: {email: a.userId + '@phone.store.invalid'}});
    signIn(a.userId);
    expect(await readSubscription(a.userId)).toEqual({email: '', verified: false, subscribed: false});
    await db.user.update({where: {id: b.userId}, data: {email: b.email.toUpperCase()}});
    deliver.mockClear();
    expect(await verify(a.userId, b.email)).toEqual({status: 'sent'});
    expect(deliver).not.toHaveBeenCalled();
    await db.verification.update({where: {id: newsletterChallengeId(a.userId)}, data: {createdAt: new Date(0)}});
    expect(await verify(a.userId, a.email)).toEqual({status: 'sent'});
    const code = deliver.mock.calls.at(-1)![0].code;
    expect(await verify(a.userId, b.email, code)).toEqual({status: 'invalid'});
    expect(await verify(a.userId, a.email, code)).toEqual({status: 'verified'});
    expect(await readSubscription(a.userId)).toEqual({email: a.email, verified: true, subscribed: false});
    expect(await db.user.findUnique({where: {email: b.email.toUpperCase()}, select: {id: true}})).toEqual({id: b.userId});
  });
  it('defaults off, can explicitly unsubscribe first, and preserves change timestamps on duplicate writes', async () => {
    const {userId} = await buyer();
    signIn(userId);
    expect(await readSubscription(userId)).toMatchObject({verified: false, subscribed: false});
    await expect(changeSubscription(userId, true)).rejects.toThrow('Verify');
    expect(await db.newsletterPreference.count({where: {userId}})).toBe(0);
    await db.user.update({where: {id: userId}, data: {emailVerified: true}});
    for (const desired of [false, true, false]) {
      expect(await changeSubscription(userId, desired)).toBe(desired);
      const before = await db.newsletterPreference.findUniqueOrThrow({where: {userId}});
      expect(await Promise.all([changeSubscription(userId, desired), changeSubscription(userId, desired)])).toEqual([desired, desired]);
      expect(await db.newsletterPreference.findUniqueOrThrow({where: {userId}})).toEqual(before);
      expect(await readSubscription(userId)).toMatchObject({verified: true, subscribed: desired});
    }
  });

  it('rejects guest, unavailable and switched sessions and validates input before modifying private data', async () => {
    const a = await buyer(), b = await buyer(), id = await product();
    signIn(a.userId);
    await trackVisit(a.userId, id, 'en');
    await db.user.update({where: {id: a.userId}, data: {emailVerified: true}});
    await changeSubscription(a.userId, true);
    await expect(trackVisit(a.userId, 'invalid', 'uk')).rejects.toThrow();
    await expect(trackVisit(a.userId, id, 'de')).rejects.toThrow();
    await expect(changeSubscription(a.userId, 'false' as unknown as boolean)).rejects.toThrow();
    signIn(b.userId);
    expect(await readSubscription(b.userId)).toMatchObject({subscribed: false});
    expect((await getRecentlyViewed(db, b.userId, 'en')).products).toEqual([]);
    await clearHistory(b.userId);
    for (const actor of [session, {status: 'guest'} as const, {status: 'unavailable'} as const]) {
      session = actor;
      await expect(readSubscription(a.userId)).rejects.toThrow();
      await expect(changeSubscription(a.userId, false)).rejects.toThrow();
      await expect(clearHistory(a.userId)).rejects.toThrow();
      await expect(trackVisit(a.userId, id, 'uk')).rejects.toThrow();
    }
    signIn(a.userId);
    expect(await readSubscription(a.userId)).toMatchObject({subscribed: true});
    expect((await getRecentlyViewed(db, a.userId, 'en')).products.map(p => p.id)).toEqual([id]);
    await clearHistory(a.userId);
    await clearHistory(a.userId);
    expect(await readSubscription(a.userId)).toMatchObject({subscribed: true});
  });
});

function homeRequest(owner: string, locale = 'en') {
  return readHome(new Request('http://localhost/api/account/home?locale=' + locale, {headers: {'x-store-owner': owner}}));
}

describe('private home response', () => {
  it('selects the current account’s latest receipt in its original currency and excludes contact details', async () => {
    const a = await basket(), b = await basket();
    const first = await pricedQuote(a);
    await db.order.create({data: {...receiptData(a, first), placedAt: new Date('2026-01-01T12:00:00Z')}});
    const last = await pricedQuote(a);
    const recent = await db.order.create({data: {...receiptData(a, last), placedAt: new Date('2026-02-01T12:00:00Z')}});
    const other = await pricedQuote(b);
    await db.order.create({data: {...receiptData(b, other), placedAt: new Date('2026-03-01T12:00:00Z')}});
    signIn(a.userId);
    const response = await homeRequest(a.userId);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('vary')).toBe('Cookie');
    expect(await response.json()).toEqual({recentlyViewed: [], latestOrder: {id: recent.id, status: recent.status,
      placedAt: recent.placedAt.toISOString(), total: {currency: 'UAH', minor: String(recent.totalMinor)}}});
  });

  it('returns ten visible cards in recency order for this locale and omits other shoppers’ visits', async () => {
    const a = await buyer(), b = await buyer();
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      const id = await product();
      await recordProductView(db, a.userId, id, 'uk');
      ids.unshift(id);
    }
    await db.productTranslation.delete({where: {productId_locale: {productId: ids[0], locale: 'en'}}});
    await db.product.update({where: {id: ids[1]}, data: {status: 'DRAFT'}});
    signIn(a.userId);
    const en = await (await homeRequest(a.userId)).json();
    expect(en.recentlyViewed.map((p: {id: string}) => p.id)).toEqual(ids.slice(2));
    expect(en.latestOrder).toBeNull();
    const uk = await (await homeRequest(a.userId, 'uk')).json();
    expect(uk.recentlyViewed.map((p: {id: string}) => p.id)).toEqual([ids[0], ...ids.slice(2, 11)]);
    signIn(b.userId);
    expect(await (await homeRequest(b.userId)).json()).toEqual({recentlyViewed: [], latestOrder: null});
  });

  it('keeps refusal headers private and scopes the home allowance to one shopper across locales', async () => {
    const a = await buyer(), b = await buyer();
    signIn(a.userId);
    for (let i = 0; i < perMinute.home; i++) expect(await checkLimit('home', a.userId)).toBeNull();
    const denied = await homeRequest(a.userId, 'uk');
    signIn(b.userId);
    expect((await homeRequest(b.userId, 'uk')).status).toBe(200);
    const failure = vi.spyOn(db, '$queryRaw').mockRejectedValueOnce(new Error('Synthetic counter outage'));
    try {
      const unavailable = await homeRequest(b.userId);
      for (const [response, status, code] of [[denied, 429, 'RATE_LIMITED'], [unavailable, 503, 'UNAVAILABLE']] as const) {
        expect(response.status).toBe(status);
        expect(response.headers.get('cache-control')).toBe('private, no-store');
        expect(response.headers.get('vary')).toBe('Cookie');
        expect(response.headers.get('retry-after')).toMatch(/^[1-9]\d*$/);
        expect(await response.json()).toEqual({code});
      }
    } finally {failure.mockRestore();}
    expect((await homeRequest(b.userId)).status).toBe(200);
  });

  it('denies guests and stale account requests and prevents caching on every error path', async () => {
    const a = await buyer(), b = await buyer();
    signIn(b.userId);
    const mismatch = await homeRequest(a.userId);
    const invalid = await homeRequest(b.userId, 'de');
    session = {status: 'guest'};
    const guest = await homeRequest(a.userId);
    session = {status: 'unavailable'};
    const unavailable = await homeRequest(a.userId);
    for (const [response, status] of [[mismatch, 409], [invalid, 400], [guest, 401], [unavailable, 503]] as const) {
      expect(response.status).toBe(status);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(response.headers.get('vary')).toBe('Cookie');
      expect(await response.text()).toBe('');
    }
  });
});
