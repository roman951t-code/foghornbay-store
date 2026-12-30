import {readFile} from 'node:fs/promises';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {parseServerEnv} from '@/env/schema';
import {Prisma} from '@/generated/prisma/client';
import {parseCatalogQuery} from '@/lib/catalog-query';
import {setManualRate} from '@/server/pricing/exchange-rates';
import {demoId} from '../../prisma/seed/demo';
import {locales} from '../../prisma/seed/fixtures';
import {loadHostedCatalog, seedHostedCatalog} from '../../prisma/seed/hosted';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {prepareOrders, verifyOrders} from '../../scripts/rehearsal/commerce';
import {temporaryDatabase} from './temporary-database';

vi.mock('server-only', () => ({}));
const {createStoreAuth} = await import('@/server/auth/create-auth');
const {getCatalogListing, getPublicCategory} = await import('@/server/catalog/category-tree');
const {getPublicHomeFeatures} = await import('@/server/content/public-content');
const {cancelPendingOrder} = await import('@/server/orders/cancel');
const {createOwnReview, deleteOwnReview, getOwnProductReview, getProductReviewPage, updateOwnReview} =
  await import('@/server/reviews/reviews');

const sql = await readFile('scripts/operations/demo-availability.sql', 'utf8');
const {data, digest} = await loadHostedCatalog();
const at = new Date('2026-12-17T10:00:00Z');
const collection = 'demo-listening-corner';
const slug = 'arco-studio';
const productId = demoId('product', slug);
const sku = 'FB-ARS-GRA';
let storage: ReturnType<typeof temporaryDatabase>;
let db: typeof storage.db;

beforeEach(async () => {
  storage = temporaryDatabase(assertLocalDatabase(process.env.DATABASE_URL, 'test'));
  db = storage.db;
  await storage.migrate();
}, 30_000);
afterEach(() => storage.close());

const provision = () => seedHostedCatalog(db, 'fixture', digest);
async function seed() {
  await setManualRate(db, '40.00');
  await provision();
}

type Row = {section: string; reference: string; locale: string | null; state: string; details: Record<string, unknown>};
function report() {
  return db.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    // Only the checked-in statement, with no user input or connection arguments.
    return tx.$queryRaw<Row[]>(Prisma.raw(sql));
  });
}

it('reports missing FX, initial zeroes, low SKUs and localized collection counts before home limits', async () => {
  expect(await report()).toContainEqual(expect.objectContaining({section: 'FX', state: 'MISSING'}));
  await seed();
  const baseline = await report();
  const variants = data.products.flatMap(p => p.variants);
  const keys = (state: string) => baseline.filter(row => row.state === state).map(row => row.reference).sort();
  expect(keys('INITIAL_ZERO')).toEqual(variants.filter(v => !v.initialStock).map(v => v.sku).sort());
  expect(keys('LOW')).toEqual(variants.filter(v => v.initialStock > 0 && v.initialStock <= 2).map(v => v.sku).sort());
  expect(keys('ZERO')).toEqual([]);
  for (const locale of locales) {
    expect(baseline.find(row => row.section === 'CATALOG' && row.locale === locale)?.details)
      .toEqual({published: 84, available: 68});
    const rows = baseline.filter(row => row.section === 'COLLECTION' && row.locale === locale);
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      const {listing} = await getCatalogListing(db, locale, parseCatalogQuery({collection: row.reference}));
      expect(row.details).toEqual({published: listing.total, available: listing.facets.inStock});
    }
  }

  const sample = 'a-sample';
  const members = ['arco-studio', 'pulse-arc', 'hush-fold'].map(s => demoId('product', s));
  await db.collection.create({data: {slug: sample, translations: {create: locales.map(locale => ({
    locale, title: 'Sample', description: 'Fixture only', publishedAt: locale === 'en' ? new Date(0) : null
  }))}, products: {create: members.map(id => ({productId: id}))}}});
  const selection = async () => (await report()).filter(row => row.reference === sample);
  const home = async () => (await getPublicHomeFeatures(db, 'en', at)).rails.find(rail => rail.slug === sample);
  expect(await selection()).toMatchObject([{locale: 'en', state: 'OK', details: {available: 3}}]);
  expect((await home())?.products).toHaveLength(3);
  await db.productVariant.updateMany({where: {productId}, data: {stock: 0}});
  expect(await selection()).toMatchObject([{state: 'LOW', details: {available: 2}}]);
  await db.productVariant.updateMany({where: {productId: {in: members.slice(1)}}, data: {stock: 0}});
  expect(await selection()).toMatchObject([{state: 'EMPTY', details: {published: 3, available: 0}}]);
  expect(await home()).toBeUndefined();
  const {listing} = await getCatalogListing(db, 'en', parseCatalogQuery({collection: sample}));
  expect(listing).toMatchObject({total: 3, facets: {inStock: 0}});
  await db.product.updateMany({where: {id: {in: members}}, data: {status: 'ARCHIVED'}});
  expect(await selection()).toMatchObject([{state: 'NO_PUBLIC_MODELS', details: {published: 0, available: 0}}]);
  await db.collection.update({where: {slug: sample}, data: {endsAt: new Date(0)}});
  expect(await selection()).toEqual([]);
}, 60_000);

async function eraseBuyer(owner: string, email: string) {
  const env = parseServerEnv(process.env);
  let otp = '';
  const auth = createStoreAuth(db, env, async message => { otp = message.code; }, async () => {});
  const origin = env.BETTER_AUTH_URL;
  const post = (path: string, body: object, cookie = '') => auth.handler(new Request(origin + '/api/auth/' + path, {
    method: 'POST', headers: {origin, cookie, 'content-type': 'application/json'}, body: JSON.stringify(body)
  }));
  expect((await post('email-otp/send-verification-otp', {email, type: 'sign-in'})).status).toBe(200);
  const login = await post('sign-in/email-otp', {email, otp});
  expect(login.status).toBe(200);
  const cookie = login.headers.getSetCookie().map(entry => entry.split(';')[0]).join('; ');
  expect((await post('delete-store-account', {owner}, cookie)).status).toBe(200);
}

it('keeps a sold-out model last through reprovisioning and erasure, then restores only the cancelled unit', async () => {
  await seed();
  const stock = async () => (await db.productVariant.findUniqueOrThrow({where: {sku}})).stock;
  const others = () => db.productVariant.findMany({where: {sku: {not: sku}}, orderBy: {sku: 'asc'},
    select: {sku: true, stock: true, priceUsdCents: true}});
  const onHome = async (locale: typeof locales[number]) =>
    (await getPublicHomeFeatures(db, locale, at)).rails.some(rail => rail.products.some(p => p.id === productId));
  await db.productVariant.update({where: {sku: 'FB-ARS-SLV'}, data: {stock: 0}});
  await db.productVariant.update({where: {sku}, data: {stock: 3}});
  const unchanged = await others();
  for (const locale of locales) expect(await onHome(locale)).toBe(true);
  const orders = await prepareOrders(db);
  const {survivor, erased} = orders;
  expect(await stock()).toBe(0);
  const rate = await setManualRate(db, '41.25');
  await provision();
  await verifyOrders(db, orders);
  const rows = await report();
  expect(rows.find(row => row.section === 'FX')?.details).toMatchObject({version: rate.version, usdToUah: rate.usdToUah});
  expect(rows.find(row => row.reference === sku)).toMatchObject({state: 'ZERO', details: {product: slug, stock: 0}});
  expect(rows.filter(row => row.section === 'CATALOG')).toMatchObject([
    {locale: 'en', details: {published: 84, available: 67}}, {locale: 'uk', details: {published: 84, available: 67}}
  ]);
  for (const locale of locales) {
    expect(await onHome(locale)).toBe(false);
    expect((await getPublicHomeFeatures(db, locale, at)).promotional.some(p => p.id === productId)).toBe(false);
    const path = ['electronics', 'audio', 'listening', 'headphones'].map(key => data.translations[locale].categories[key].slug);
    for (const sort of ['newest', 'price-asc', 'price-desc']) {
      const query = parseCatalogQuery({sort, perPage: '2', page: '2'});
      const category = await getPublicCategory(db, locale, path, query);
      expect(category?.listing).toMatchObject({total: 3, pages: 2, products: [{slug, inStock: false}]});
      const {listing} = await getCatalogListing(db, locale, parseCatalogQuery({sort, collection, perPage: '9', page: '2'}));
      expect(listing).toMatchObject({total: 12, pages: 2, facets: {inStock: 9}});
      expect(listing.products.every(product => !product.inStock)).toBe(true);
      expect(listing.products.map(product => product.slug).sort()).toEqual([slug, 'cove-mini', 'dot-ceramic']);
    }
  }

  await createOwnReview(db, erased.userId, productId, {locale: 'en', rating: 3, comment: 'Sample order'});
  await eraseBuyer(erased.userId, erased.request.contactEmail);
  expect(await db.order.count({where: {id: erased.orderId}})).toBe(0);
  expect(await db.review.count({where: {productId}})).toBe(0);
  expect(await stock()).toBe(0);
  expect(await cancelPendingOrder(db, erased.userId, survivor.orderId)).toBe('missing');
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await cancelPendingOrder(db, survivor.userId, survivor.orderId)).toBe('cancelled');
    expect(await stock()).toBe(1);
  }
  await provision();
  const remaining = await db.order.findUniqueOrThrow({where: {id: survivor.orderId}, include: {
    items: true, quote: true, events: true, payment: true, notification: true
  }});
  expect(remaining).toMatchObject({status: 'CANCELLED', payment: {status: 'VOIDED'}, notification: null,
    items: survivor.order.items, quote: survivor.order.quote, totalMinor: survivor.order.totalMinor});
  expect(remaining.events.filter(event => event.kind === 'CANCELLED')).toHaveLength(1);
  expect((await db.coupon.findUniqueOrThrow({where: {code: 'DEMO10'}})).erasedUses).toBe(1);
  expect(await others()).toEqual(unchanged);
  expect(await stock()).toBe(1);
  expect((await report()).find(row => row.reference === sku)).toMatchObject({state: 'LOW', details: {stock: 1}});
  for (const locale of locales) expect(await onHome(locale)).toBe(true);
}, 60_000);

it('hides only the inspected review revision and preserves criticism, author controls and other orders', async () => {
  await seed();
  const orders = await prepareOrders(db);
  const author = orders.erased.userId;
  const critic = orders.survivor.userId;
  const otherProduct = demoId('product', 'pulse-arc');
  const feedback = {locale: 'en' as const, rating: 5, comment: 'Synthetic report sample'};
  const reported = await createOwnReview(db, author, productId, feedback);
  const criticism = await createOwnReview(db, critic, productId, {...feedback, rating: 1.5, comment: 'Too heavy for me'});
  const other = await createOwnReview(db, author, otherProduct, feedback);
  const untouched = () => db.review.findMany({where: {id: {not: reported.id}}, orderBy: {id: 'asc'}});
  const baseline = await untouched();
  const read = () => db.review.findUniqueOrThrow({where: reported});
  // Rehearse one separately approved decision inside this test schema only.
  const hide = (targetProduct: string, seen: Date) => db.review.updateMany({
    where: {id: reported.id, productId: targetProduct, status: 'PUBLISHED', updatedAt: seen},
    data: {status: 'HIDDEN', updatedAt: new Date(Math.max(Date.now(), seen.getTime() + 1))}
  });
  async function checkPublic(ids: string[], average: number) {
    for (const locale of locales) {
      const page = await getProductReviewPage(db, productId, locale, 1);
      expect(page.items.map(item => item.id).sort()).toEqual([...ids].sort());
      expect(page).toMatchObject({count: ids.length, average});
      const {listing} = await getCatalogListing(db, locale, parseCatalogQuery({collection}));
      const home = await getPublicHomeFeatures(db, locale, at);
      const expected = {reviewCount: ids.length, rating: average};
      expect(listing.products.find(p => p.id === productId)).toMatchObject(expected);
      expect(home.rails.flatMap(rail => rail.products).find(p => p.id === productId)).toMatchObject(expected);
    }
  }

  await checkPublic([reported.id, criticism.id], 3.25);
  const original = await read();
  expect(await updateOwnReview(db, author, reported.id, {comment: 'Updated synthetic report sample'}, original.updatedAt)).toBe(true);
  expect(await hide(productId, original.updatedAt)).toEqual({count: 0});
  const inspected = await read();
  expect(await hide(otherProduct, inspected.updatedAt)).toEqual({count: 0});
  expect(await hide(productId, inspected.updatedAt)).toEqual({count: 1});
  expect(await hide(productId, inspected.updatedAt)).toEqual({count: 0});
  expect(await read()).toEqual({...inspected, status: 'HIDDEN', updatedAt: expect.any(Date)});
  await checkPublic([criticism.id], 1.5);
  await provision();
  await verifyOrders(db, orders);
  expect(await untouched()).toEqual(baseline);
  expect(await deleteOwnReview(db, critic, reported.id)).toBe(false);
  await expect(createOwnReview(db, author, productId, feedback)).rejects.toMatchObject({code: 'P2002'});
  const hidden = await getOwnProductReview(db, author, productId);
  expect(hidden).toMatchObject({status: 'HIDDEN', id: reported.id});
  expect(await updateOwnReview(db, author, reported.id, {rating: 4}, hidden!.updatedAt)).toBe(true);
  expect(await read()).toMatchObject({status: 'HIDDEN', ratingHalfSteps: 8});
  await checkPublic([criticism.id], 1.5);
  expect(await deleteOwnReview(db, author, reported.id, (await read()).updatedAt)).toBe(true);
  const fresh = await createOwnReview(db, author, productId, {...feedback, rating: 3.5, comment: 'Replacement sample'});
  expect(await hide(productId, inspected.updatedAt)).toEqual({count: 0});
  await checkPublic([fresh.id, criticism.id], 2.5);
  await eraseBuyer(author, orders.erased.request.contactEmail);
  expect(await db.review.findMany({orderBy: {id: 'asc'}})).toEqual(baseline.filter(row => row.id !== other.id));
  await checkPublic([criticism.id], 1.5);
}, 60_000);
