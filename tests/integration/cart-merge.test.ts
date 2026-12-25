import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import type {StoreSession} from '@/lib/auth';
import {cartBatchSize, cartEdit, cartTransfer, maxCartQuantity, type CartLine, type CartTransfer} from '@/lib/cart';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {temporaryDatabase} from './temporary-database';

vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({getDatabase: () => db}));
vi.mock('@/server/auth/store-session', () => ({readStoreAuth: async () => ({session})}));
let session: StoreSession = {status: 'guest'};
const {readAccountCart, mergeAccountCart, setCartQuantity} = await import('@/app/actions/cart-products');
const {changeCartLine, getAccountCart, readCartOffers, transferGuestCart} = await import('@/server/cart/card-items');
const {setManualRate} = await import('@/server/pricing/exchange-rates');
const fixture = temporaryDatabase(assertLocalDatabase(process.env.DATABASE_URL, 'test'));
const db = fixture.db;
let productId: string;

beforeAll(async () => {
  await fixture.migrate();
  const category = await db.category.create({data: {slugUk: 'cart', slugEn: 'cart'}});
  const defaultVariantId = randomUUID();
  productId = randomUUID();
  await db.$transaction(async tx => {
    await tx.product.create({data: {id: productId, primaryCategoryId: category.id, defaultVariantId, slug: 'cart',
      status: 'PUBLISHED', translations: {create: [
        {locale: 'en', name: 'Cart fixture', description: 'Test product'}, {locale: 'uk', name: 'Cart fixture', description: 'Test product'}
      ]}}});
    await tx.productVariant.create({data: {id: defaultVariantId, productId, sku: 'cart-default', stock: 0, priceUsdCents: 100}});
  });
});
afterAll(fixture.close);

async function buyer() {
  const id = randomUUID();
  await db.user.create({data: {id, name: 'Cart owner', email: id + '@example.test'}});
  return id;
}

async function sku(stock: number) {
  const id = randomUUID();
  await db.productVariant.create({data: {id, productId, sku: 'cart-' + id, options: {finish: id}, stock, priceUsdCents: 200}});
  return id;
}

function batch(...lines: CartLine[]): CartTransfer {
  return {id: randomUUID(), locale: 'en', lines};
}

describe('SKU quantity and guest transfer', () => {
  it('validates IDs, whole-unit bounds, transfer size, canonical SKU uniqueness and version format', () => {
    const variantId = randomUUID();
    const edit = {variantId, quantity: 2, version: '0'};
    for (const quantity of [-1, 1.5, '2', true, maxCartQuantity + 1]) {
      expect(cartEdit.safeParse({...edit, quantity}).success).toBe(false);
    }
    for (const version of [-1, '01', '-1', '0.0', '']) expect(cartEdit.safeParse({...edit, version}).success).toBe(false);
    expect(cartEdit.safeParse({...edit, variantId: 'missing'}).success).toBe(false);
    expect(cartEdit.safeParse({...edit, price: 1}).success).toBe(false);
    const transfer = batch({variantId, quantity: 1});
    const invalidLines = [[], [{variantId, quantity: 0}], [{variantId, quantity: maxCartQuantity + 1}],
      [transfer.lines[0], {variantId: variantId.toUpperCase(), quantity: 1}],
      Array.from({length: cartBatchSize + 1}, () => ({variantId: randomUUID(), quantity: 1}))];
    for (const lines of invalidLines) expect(cartTransfer.safeParse({...transfer, lines}).success).toBe(false);
    expect(cartTransfer.safeParse({...transfer, id: 'invalid'}).success).toBe(false);
  });

  it('merges overlapping units up to current stock and the per-SKU limit and preserves existing overstock lines', async () => {
    const owner = await buyer();
    const limited = await sku(5), plentiful = await sku(150), overstock = await sku(8), missing = randomUUID();
    for (const [index, [variantId, quantity]] of ([[limited, 3], [plentiful, 96], [overstock, 8]] as const).entries()) {
      expect(await changeCartLine(db, owner, 'en', {variantId, quantity, version: String(index)})).toBe('added');
    }
    await db.productVariant.update({where: {id: overstock}, data: {stock: 3}});
    const transfer = batch(...[limited, plentiful, overstock, missing].map(variantId => ({variantId, quantity: 8})));
    const result = await transferGuestCart(db, owner, transfer, '3');
    expect(result.status).toBe('merged');
    if (result.status !== 'merged') throw new Error('Expected transfer acknowledgement');
    expect(result.applied).toHaveLength(4);
    expect(result.applied).toEqual(expect.arrayContaining([
      {variantId: limited, quantity: 2}, {variantId: plentiful, quantity: 3},
      {variantId: overstock, quantity: 0}, {variantId: missing, quantity: 0}
    ]));
    const cart = await getAccountCart(db, owner);
    expect(cart.version).toBe('5');
    expect(cart.lines).toHaveLength(3);
    expect(cart.lines).toEqual(expect.arrayContaining([
      {variantId: limited, quantity: 5}, {variantId: plentiful, quantity: maxCartQuantity}, {variantId: overstock, quantity: 8}
    ]));
    expect((await db.productVariant.findUniqueOrThrow({where: {id: limited}})).stock).toBe(5);
  });

  it('replays the committed acknowledgement before checking a stale revision, new stock or later removals', async () => {
    const owner = await buyer(), other = await buyer();
    const first = await sku(9), second = await sku(4);
    const transfer = batch({variantId: first, quantity: 6}, {variantId: second, quantity: 4});
    const committed = await transferGuestCart(db, owner, transfer, '0');
    expect(committed.status).toBe('merged');
    await changeCartLine(db, owner, 'en', {variantId: first, quantity: 0, version: '2'});
    await db.productVariant.update({where: {id: second}, data: {stock: 0}});
    const afterRemoval = await getAccountCart(db, owner);
    expect(afterRemoval).toEqual({version: '3', lines: [{variantId: second, quantity: 4}]});

    // A lost response leaves exactly the same batch in the browser's durable queue.
    expect(await transferGuestCart(db, owner, {...transfer, lines: transfer.lines.toReversed()}, '0')).toEqual(committed);
    expect(await getAccountCart(db, owner)).toEqual(afterRemoval);
    expect(await transferGuestCart(db, owner, {...transfer, lines: [{variantId: first, quantity: 1}]}, '3'))
      .toEqual({status: 'idempotencyConflict'});
    expect(await transferGuestCart(db, other, transfer, '0')).toEqual({status: 'idempotencyConflict'});
    expect(await getAccountCart(db, other)).toEqual({version: '0', lines: []});
  });

  it('serializes simultaneous transfer attempts and allows a different stale batch to retry after refresh', async () => {
    const owner = await buyer();
    const variantId = await sku(25);
    const transfer = batch({variantId, quantity: 3});
    const concurrent = await Promise.all([transferGuestCart(db, owner, transfer, '0'), transferGuestCart(db, owner, transfer, '0')]);
    expect(concurrent).toEqual([1, 2].map(() => ({status: 'merged', applied: [{variantId, quantity: 3}]})));
    const next = batch({variantId, quantity: 2});
    expect(await transferGuestCart(db, owner, next, '0')).toEqual({status: 'cartChanged'});
    expect(await db.cartTransfer.count({where: {id: next.id}})).toBe(0);
    const refreshed = await getAccountCart(db, owner);
    expect(refreshed).toEqual({version: '1', lines: [{variantId, quantity: 3}]});
    await transferGuestCart(db, owner, next, refreshed.version);
    expect(await getAccountCart(db, owner)).toEqual({version: '2', lines: [{variantId, quantity: 5}]});
  });

  it('rolls back the receipt and earlier line writes when a later line fails and accepts a retry', async () => {
    const owner = await buyer();
    const [first, second] = (await Promise.all([sku(99), sku(99)])).sort();
    await changeCartLine(db, owner, 'en', {variantId: first, quantity: 2, version: '0'});
    const before = await getAccountCart(db, owner);
    const transfer = batch({variantId: first, quantity: 1}, {variantId: second, quantity: 66});

    // The fixture owns its schema. Fail the second SKU after the receipt and first SKU write.
    await db.$executeRaw`ALTER TABLE "CartLine" ADD CONSTRAINT fixture_reject_second CHECK (quantity <> 66)`;
    try {
      await expect(transferGuestCart(db, owner, transfer, before.version)).rejects.toThrow();
      expect(await getAccountCart(db, owner)).toEqual(before);
      expect(await db.cartTransfer.count({where: {id: transfer.id}})).toBe(0);
    } finally {
      await db.$executeRaw`ALTER TABLE "CartLine" DROP CONSTRAINT fixture_reject_second`;
    }
    const expected = {status: 'merged', applied: transfer.lines};
    expect(await transferGuestCart(db, owner, transfer, before.version)).toEqual(expected);
    expect(await transferGuestCart(db, owner, transfer, before.version)).toEqual(expected);
    expect(await getAccountCart(db, owner)).toEqual({version: '3', lines: [
      {variantId: first, quantity: 3}, {variantId: second, quantity: 66}
    ]});
  });

  it('allows exactly one account to claim a transfer even when two accounts race', async () => {
    const owners = await Promise.all([buyer(), buyer()]);
    const variantId = await sku(12);
    const transfer = batch({variantId, quantity: 3});
    const results = await Promise.all(owners.map(user => transferGuestCart(db, user, transfer, '0')));
    expect(results.map(result => result.status).sort()).toEqual(['idempotencyConflict', 'merged']);
    for (const [index, result] of results.entries()) {
      expect(await getAccountCart(db, owners[index])).toEqual(result.status === 'merged'
        ? {version: '1', lines: [{variantId, quantity: 3}]} : {version: '0', lines: []});
    }
  });

  it('rejects stale account reads, writes and transfers after logout or an account switch', async () => {
    const owner = await buyer(), other = await buyer(), variantId = await sku(4);
    const edit = {variantId, quantity: 2, version: '0'};
    const transfer = batch({variantId, quantity: 1});
    await changeCartLine(db, owner, 'en', edit);
    for (const actor of [
      {status: 'guest'}, {status: 'unavailable'},
      {status: 'authenticated', user: {id: other, name: 'Other owner'}, expiresAt: '2100-01-01T00:00:00Z'}
    ] as const) {
      session = actor;
      await expect(readAccountCart(owner)).rejects.toThrow();
      await expect(mergeAccountCart(owner, transfer, '1')).rejects.toThrow();
      expect(await setCartQuantity(owner, 'en', {...edit, quantity: 0, version: '1'}))
        .toBe(actor.status === 'unavailable' ? 'failed' : 'sessionChanged');
    }
    expect(await readAccountCart(other)).toEqual({version: '0', lines: []});
    expect(await getAccountCart(db, owner)).toEqual({version: '1', lines: [{variantId, quantity: 2}]});
    expect(await db.cartTransfer.count({where: {id: transfer.id}})).toBe(0);
  });

  it('rechecks localized price, FX, markdown and stock against the database', async () => {
    const user = await buyer(), variantId = await sku(4);
    const edit = {variantId, quantity: 3, version: '0'};
    expect(await changeCartLine(db, user, 'uk', edit)).toBe('unavailable');
    await setManualRate(db, '40');
    const offer = async () => (await db.$transaction(tx => readCartOffers(tx, 'uk', [variantId]))).get(variantId);
    expect(await offer()).toEqual({unitPrice: {currency: 'UAH', minor: '8000'}, markdownBps: 0, quantityOffer: false, stock: 4});
    await db.productVariant.update({where: {id: variantId}, data: {stock: 2, priceUsdCents: 350, markdown: {create: {basisPoints: 500}}}});
    expect(await offer()).toEqual({unitPrice: {currency: 'UAH', minor: '14000'}, markdownBps: 500, quantityOffer: false, stock: 2});
    expect(await changeCartLine(db, null, 'uk', edit)).toBe('outOfStock');
    expect(await changeCartLine(db, user, 'uk', edit)).toBe('outOfStock');
    expect(await getAccountCart(db, user)).toEqual({version: '0', lines: []});
    await setManualRate(db, '45');
    expect((await offer())?.unitPrice).toEqual({currency: 'UAH', minor: '15750'});
  });
});
