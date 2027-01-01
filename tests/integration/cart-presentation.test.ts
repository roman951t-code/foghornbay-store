import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import type {StoreSession} from '@/lib/auth';
import {cartBatchSize, type CartLine} from '@/lib/cart';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {temporaryDatabase} from './temporary-database';

vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({getDatabase: () => db}));
vi.mock('@/server/auth/store-session', () => ({readStoreAuth: async () => ({session})}));
const {loadCartPresentation} = await import('@/lib/load-cart-presentation');
const {readCartPresentationBatch} = await import('@/app/actions/cart-presentation');
const {clearStoreCart} = await import('@/app/actions/cart-products');
const {setManualRate} = await import('@/server/pricing/exchange-rates');

const fixture = temporaryDatabase(assertLocalDatabase(process.env.DATABASE_URL, 'test'));
const db = fixture.db;
let session: StoreSession = {status: 'guest'};
let categoryId: string;

beforeAll(async () => {
  await fixture.migrate();
  categoryId = (await db.category.create({data: {slugEn: 'electronics', slugUk: 'electronics'}})).id;
});
beforeEach(() => { session = {status: 'guest'}; });
afterAll(fixture.close);

async function product(stock = 9, locales: ('en' | 'uk')[] = ['en', 'uk']) {
  const variantId = randomUUID(), productId = randomUUID(), sku = 'sku-' + variantId;
  await db.$transaction(async tx => {
    await tx.product.create({data: {id: productId, slug: productId, status: 'PUBLISHED', primaryCategoryId: categoryId,
      defaultVariantId: variantId, translations: {create: locales.map(locale => ({locale, name: locale + ' product', description: 'Example'}))},
      media: {create: {url: '/demo-catalog/arco-studio.jpg',
        translations: {create: locales.map(locale => ({locale, alt: locale + ' photo'}))}}}}});
    await tx.productVariant.create({data: {id: variantId, productId, sku, priceUsdCents: 101, stock,
      markdown: {create: {basisPoints: 5000}}}});
  });
  return {variantId, productId, sku};
}

async function guest(lines: CartLine[], locale: 'en' | 'uk' = 'en') {
  const result = await loadCartPresentation(null, locale, {version: '0', lines});
  if (result === 'cartChanged') throw new Error('Expected a guest cart preview');
  return result;
}

describe('cart presentation', () => {
  it('withdraws the quantity price and blocks checkout when stock falls below the threshold', async () => {
    const {productId, variantId} = await product(2);
    await db.product.update({where: {id: productId}, data: {slug: 'arco-studio'}});
    const lines = [{variantId, quantity: 2}];
    const markedDown = await guest(lines);
    expect(markedDown.lines[0].quantityPrice).toBeUndefined();
    expect(markedDown.totals?.total.minor).toBe('101');
    await db.variantMarkdown.delete({where: {variantId}});
    expect(await guest(lines)).toMatchObject({
      lines: [{quantityPrice: {minor: '91'}, lineTotal: {minor: '182'}}], totals: {total: {minor: '182'}}
    });
    await db.productVariant.update({where: {id: variantId}, data: {stock: 1}});
    const changed = await guest(lines);
    expect(changed.lines[0]).toMatchObject({status: 'insufficientStock', lineTotal: {minor: '202'}});
    expect(changed.lines[0].quantityPrice).toBeUndefined();
    expect(changed.totals).toBeNull();
  });

  it('reads localized merchandise and rounds the markdown on the extended line', async () => {
    const {variantId, sku, productId} = await product();
    const lines = [{variantId, quantity: 3}];
    const english = await guest(lines);
    expect(english.lines[0]).toMatchObject({variantId, name: 'en product', sku, slug: productId, stock: 9,
      image: {url: '/demo-catalog/arco-studio.jpg', alt: 'en photo'}, status: 'available',
      unitPrice: {currency: 'USD', minor: '101'}, lineTotal: {currency: 'USD', minor: '151'}, markdownBps: 5000});
    expect(english.totals).toEqual({subtotal: {currency: 'USD', minor: '303'}, discount: {currency: 'USD', minor: '152'},
      total: {currency: 'USD', minor: '151'}});

    const withoutRate = await guest(lines, 'uk');
    expect(withoutRate.lines[0]).toMatchObject({name: 'uk product', status: 'unpriced', unitPrice: null, lineTotal: null});
    expect(withoutRate.totals).toBeNull();
    await setManualRate(db, '40.12345');
    const ukrainian = await guest(lines, 'uk');
    expect(ukrainian.lines[0]).toMatchObject({name: 'uk product', image: {alt: 'uk photo'}, unitPrice: {currency: 'UAH', minor: '4052'}});
    expect(ukrainian.totals?.discount.minor).toBe('6078');

    await db.productVariant.update({where: {id: variantId}, data: {priceUsdCents: 200, stock: 1}});
    const changed = await guest(lines);
    expect(changed.lines[0]).toMatchObject({status: 'insufficientStock', stock: 1, quantity: 3, unitPrice: {minor: '200'}});
    expect(changed.totals).toBeNull();
  });

  it('keeps unpublished, missing and untranslated lines removable without disclosing their product data', async () => {
    const ukOnly = await product(9, ['uk']), hidden = await product(), missing = randomUUID();
    await db.product.update({where: {id: hidden.productId}, data: {status: 'ARCHIVED'}});
    const lines = [ukOnly.variantId, hidden.variantId, missing].map(variantId => ({variantId, quantity: 1}));
    const result = await guest(lines);
    expect(result.lines.map(line => line.variantId)).toEqual(lines.map(line => line.variantId));
    for (const line of result.lines) expect(line).toMatchObject({status: 'unavailable', name: null, sku: null,
      slug: null, image: null, unitPrice: null, lineTotal: null});
    expect(result.totals).toBeNull();
  });

  it('checks the account, cart version and membership and prices the server-owned quantity', async () => {
    const owner = randomUUID(), other = randomUUID(), {variantId} = await product();
    await db.user.create({data: {id: owner, name: 'Owner', email: owner + '@example.test'}});
    const customer = await db.customer.create({data: {userId: owner, cart: {create: {}}}});
    await db.cartLine.create({data: {variantId, customerId: customer.id, quantity: 3}});
    const input = {version: '1', lines: [{variantId, quantity: 99}]};
    await expect(readCartPresentationBatch(owner, 'en', input)).rejects.toThrow('session changed');
    session = {status: 'authenticated', user: {id: owner, name: 'Owner'}, expiresAt: '2100-01-01T00:00:00Z'};
    await expect(readCartPresentationBatch(other, 'en', input)).rejects.toThrow('session changed');
    await expect(readCartPresentationBatch(null, 'en', input)).rejects.toThrow('session changed');
    expect(await readCartPresentationBatch(owner, 'en', {...input, version: '0'})).toBe('cartChanged');
    expect(await readCartPresentationBatch(owner, 'en', {...input, lines: [{variantId: randomUUID(), quantity: 1}]})).toBe('cartChanged');
    const result = await loadCartPresentation(owner, 'en', input);
    expect(result).toMatchObject({lines: [{variantId, quantity: 3}], totals: {total: {currency: 'USD', minor: '151'}}});
  });

  it('applies eligible coupons after SKU markdowns and rechecks minimums and customer limits', async () => {
    const {variantId} = await product();
    const cart = {version: '0', lines: [{variantId, quantity: 3}]};
    const code = 'CART10';
    await db.coupon.create({data: {code, currency: 'USD', percentBps: 1000, minimumSubtotalMinor: 100n}});
    expect(await loadCartPresentation(null, 'en', cart, ' cart10 ')).toMatchObject({
      couponDiscount: {currency: 'USD', minor: '15'}, totals: {total: {minor: '136'}}
    });
    expect(await loadCartPresentation(null, 'en', {...cart, lines: [{variantId, quantity: 1}]}, code))
      .toMatchObject({invalidCoupon: true, totals: {total: {minor: '50'}}});
    await db.coupon.update({where: {code}, data: {maxUsesPerCustomer: 1}});
    expect(await loadCartPresentation(null, 'en', cart, code)).toMatchObject({invalidCoupon: true});
    expect(await db.order.count()).toBe(0);
  });

  it('clears only the signed-in cart at the confirmed version and protects later additions on replay', async () => {
    const {variantId} = await product();
    async function shopper() {
      const id = randomUUID();
      await db.user.create({data: {id, name: 'Shopper', email: id + '@example.test'}});
      const customer = await db.customer.create({data: {userId: id, cart: {create: {}}}});
      const line = {variantId, customerId: customer.id, quantity: 2};
      await db.cartLine.create({data: line});
      return {id, line};
    }
    const owner = await shopper(), other = await shopper();
    expect(await clearStoreCart(owner.id, '1')).toBe('sessionChanged');
    session = {status: 'authenticated', user: {id: owner.id, name: 'Shopper'}, expiresAt: '2100-01-01T00:00:00Z'};
    expect(await clearStoreCart(other.id, '1')).toBe('sessionChanged');
    expect(await clearStoreCart(owner.id, '0')).toBe('cartChanged');
    expect(await clearStoreCart(owner.id, '1')).toBe('removed');
    expect(await db.cartLine.count({where: {customerId: owner.line.customerId}})).toBe(0);
    await db.cartLine.create({data: owner.line});
    expect(await clearStoreCart(owner.id, '1')).toBe('cartChanged');
    expect(await db.cartLine.count({where: {variantId}})).toBe(2);
  });

  it('loads all guest batches and refuses oversized, duplicate and invalid reads at the action boundary', async () => {
    const lines = Array.from({length: cartBatchSize + 1}, () => ({variantId: randomUUID(), quantity: 1}));
    expect((await guest(lines)).lines).toHaveLength(cartBatchSize + 1);
    for (const invalid of [lines, [lines[0], lines[0]], [{...lines[0], quantity: 100}], [{...lines[0], quantity: 0}]]) {
      await expect(readCartPresentationBatch(null, 'en', {version: '0', lines: invalid})).rejects.toThrow();
    }
  });
});
