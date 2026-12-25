import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {basket, buyer, db, pricedQuote, receiptData, setupCommerce, teardownCommerce} from './commerce-fixture';
import type {StoreSession} from '@/lib/auth';

vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({getDatabase: () => db}));
vi.mock('@/server/auth/store-session', () => ({readStoreAuth: async () => ({session})}));
const {readOrderHistory} = await import('@/server/orders/history');
const {readOrderSuccess} = await import('@/server/checkout/success');
const {reorder} = await import('@/server/orders/reorder');
const {reorderItems} = await import('@/app/actions/reorder');
let session: StoreSession = {status: 'guest'};
beforeAll(setupCommerce, 30000);
afterAll(teardownCommerce);

async function purchase() {
  const source = await basket();
  await db.productTranslation.create({data: {productId: source.productId, locale: 'en', name: 'Live radio', description: 'Radio'}});
  const order = await db.order.create({data: receiptData(source, await pricedQuote(source))});
  return {...source, order};
}

describe('private order history and reorder', () => {
  it('reads the frozen receipt in its purchase currency, alongside independently updated statuses', async () => {
    const {userId, order, productId, address} = await purchase();
    await db.order.update({where: {id: order.id}, data: {status: 'COMPLETED', fulfillmentStatus: 'DELIVERED'}});
    await db.orderPayment.update({where: {orderId: order.id}, data: {status: 'SIMULATED'}});
    await db.customerAddress.delete({where: {id: address.id}});
    await db.product.delete({where: {id: productId}});
    const view = (await readOrderHistory(db, userId, 'en', 1, order.id)).orders[0];
    expect(view).toMatchObject({id: order.id, status: 'COMPLETED', fulfillment: 'DELIVERED', payment: 'SIMULATED',
      total: {currency: 'UAH', minor: '15975'}, address: {city: 'Demo City'}, shipping: {minor: '75'},
      itemDiscount: {minor: '50'}, couponDiscount: {minor: '100'}, discount: {minor: '150'},
      items: [{name: 'FM-20', options: ['color: blue'], quantity: 2, unit: {minor: '8025'},
        discount: {minor: '50'}, amount: {minor: '16000'}, image: null, productSlug: null}]});
    expect((await reorder(db, userId, 'en', order.id, randomUUID()))).toMatchObject({
      status: 'applied', lines: [{added: 0, requested: 2, reason: 'unavailable'}]});
  });

  it('labels saved options in the requested locale after the live variant changes', async () => {
    const {userId, variant, order} = await purchase();
    const attribute = await db.attributeDefinition.create({data: {code: 'color',
      translations: {create: {locale: 'en', name: 'Colour'}},
      values: {create: {code: 'blue', translations: {create: {locale: 'en', label: 'Ocean blue'}}}}
    }});
    try {
      await db.productVariant.update({where: {id: variant.id}, data: {options: {color: 'red'}}});
      const history = (locale: 'uk' | 'en') => readOrderHistory(db, userId, locale, 1, order.id);
      expect((await history('en')).orders[0].items[0]).toMatchObject({sku: variant.sku, options: ['Ocean blue']});
      expect((await history('uk')).orders[0].items[0].options).toEqual(['color: blue']);
      expect((await readOrderSuccess(db, userId, order.id, 'en'))?.items[0]).toMatchObject({sku: variant.sku, variantLabel: 'Ocean blue'});
      expect((await readOrderSuccess(db, userId, order.id, 'uk'))?.items[0].variantLabel).toBe('color: blue');
    } finally {
      await db.attributeDefinition.delete({where: {id: attribute.id}});
    }
  });

  it('paginates only the owner’s orders newest first and clamps both ends of the range', async () => {
    const source = await purchase();
    for (let i = 0; i < 10; i++) await db.order.create({data: receiptData(source, await pricedQuote(source))});
    const head = await readOrderHistory(db, source.userId, 'en', 0);
    const tail = await readOrderHistory(db, source.userId, 'en', 999);
    expect(head.page).toBe(1); expect(head.pages).toBe(2); expect(head.orders).toHaveLength(10);
    expect(tail.page).toBe(2); expect(tail.orders).toHaveLength(1);
    const smaller = await readOrderHistory(db, source.userId, 'uk', 2, undefined, 8);
    const larger = await readOrderHistory(db, source.userId, 'en', 2, undefined, 16);
    const invalid = await readOrderHistory(db, source.userId, 'en', 1, undefined, 500);
    expect(smaller.orders).toHaveLength(3);
    expect(larger.page).toBe(1);
    expect(larger.pages).toBe(1);
    expect(larger.orders).toHaveLength(11);
    expect(invalid.orders).toHaveLength(10);
    const all = [...head.orders, ...tail.orders];
    expect(new Set(all.map(o=>o.id)).size).toBe(11);
    expect(all.map(o=>o.placedAt)).toEqual(all.map(o=>o.placedAt).sort().reverse());
  });

  it('isolates foreign orders, stale account tabs, signed-out users and invalid identifiers', async () => {
    const source = await purchase(), other = await buyer(), key = randomUUID();
    for (const id of [source.order.id, 'bad-id', randomUUID()]) {
      expect((await readOrderHistory(db, other.userId, 'en', 1, id)).orders).toEqual([]);
      expect(await reorder(db, other.userId, 'en', id, key)).toEqual({status: 'missing'});
    }
    expect((await readOrderHistory(db, other.userId, 'en')).orders).toEqual([]);
    session = {status: 'guest'};
    expect(await reorderItems(source.userId, 'en', source.order.id, key)).toEqual({status: 'sessionChanged'});
    session = {status: 'authenticated', user: {id: other.userId, name: 'Other'}, expiresAt: '2100-01-01T00:00:00Z'};
    expect(await reorderItems(source.userId, 'en', source.order.id, key)).toEqual({status: 'sessionChanged'});
    expect(await db.cartTransfer.findUnique({where: {id:key}})).toBeNull();
  });

  it('prices a reorder with the existing SKU quantity and the remaining stock', async () => {
    const s = await purchase();
    await db.product.update({where: {id: s.productId}, data: {slug: 'vector-mini'}});
    await db.cartLine.update({where: {id: s.line.id}, data: {quantity: 1}});
    const setStock = (stock: number) => db.productVariant.update({where: {id: s.variant.id}, data: {stock}});
    const submit = () => reorder(db, s.userId, 'en', s.order.id, randomUUID());
    await setStock(2);
    expect(await submit()).toMatchObject({lines: [{added: 1, unit: {minor: '180'}}]});
    await db.variantMarkdown.create({data: {variantId: s.variant.id, basisPoints: 500}});
    await setStock(4);
    expect(await submit()).toMatchObject({lines: [{added: 2, unit: {minor: '190'}}]});
    await db.variantMarkdown.delete({where: {variantId: s.variant.id}});
    await setStock(1);
    expect(await submit()).toMatchObject({lines: [{added: 0, reason: 'stock', unit: {minor: '200'}}]});
  });

  it('adds only available room at current sale prices and replays once after a lost response', async () => {
    const s = await purchase(), key = randomUUID(), another = await basket();
    await db.cartLine.create({data: {customerId: s.customerId, variantId: another.variant.id, quantity: 1}});
    await db.productVariant.update({where: {id: s.variant.id}, data: {priceUsdCents: 500, stock: 3, markdown: {create: {basisPoints: 1000}}}});
    const submit = () => reorder(db, s.userId, 'en', s.order.id, key);
    const [first, concurrent] = await Promise.all([submit(), submit()]);
    expect(first).toMatchObject({status: 'applied', lines: [{sku: s.variant.sku, requested: 2, added: 1, unit: {currency: 'USD', minor: '450'}, reason: 'stock'}]});
    expect(concurrent).toEqual(first);
    expect(await db.cartLine.findUnique({where: {id: s.line.id}})).toMatchObject({quantity: 3});
    await db.cartLine.delete({where: {id: s.line.id}});
    expect(await submit()).toEqual(first);
    expect(await db.cartLine.findMany({where: {customerId: s.customerId}})).toMatchObject([{variantId: another.variant.id, quantity: 1}]);
    expect(await reorder(db, s.userId, 'uk', s.order.id, key)).toEqual({status: 'conflict'});
    expect(await db.order.count({where: {customerId: s.customerId}})).toBe(1);
    expect(await db.orderPayment.count({where: {orderId: s.order.id}})).toBe(1);
    expect(await db.productVariant.findUnique({where:{id:s.variant.id}})).toMatchObject({stock:3});
  });

  it('reports the per-SKU cap, stock exhaustion, unpublished products and discontinued SKUs', async () => {
    const s = await purchase();
    const submit = () => reorder(db, s.userId, 'en', s.order.id, randomUUID());
    await db.productVariant.update({where:{id:s.variant.id},data:{stock:150}});
    await db.cartLine.update({where:{id:s.line.id},data:{quantity:98}});
    expect(await submit()).toMatchObject({lines:[{added:1,reason:'limit'}]});
    expect(await submit()).toMatchObject({lines:[{added:0,reason:'limit'}]});
    await db.productVariant.update({where:{id:s.variant.id},data:{stock:0}});
    expect(await submit()).toMatchObject({lines:[{added:0,reason:'stock'}]});
    await db.productVariant.update({where:{id:s.variant.id},data:{stock:150,sku:'replacement-'+randomUUID()}});
    expect(await submit()).toMatchObject({lines:[{added:0,reason:'unavailable'}]});
    await db.product.update({where:{id:s.productId},data:{status:'DRAFT'}});
    expect(await submit()).toMatchObject({lines:[{added:0,reason:'unavailable'}]});
    expect(await db.cartLine.findUnique({where:{id:s.line.id}})).toMatchObject({quantity:99});
  });
});

describe('customer cancellation', () => {
  const cancel = async (user: string, id: string) => (await import('@/server/orders/cancel')).cancelPendingOrder(db, user, id);

  it('restores stock once across simultaneous requests and retries', async () => {
    const {order, userId, variant} = await purchase();
    const orderId = order.id;
    await db.orderNotification.create({data: {orderId}});
    expect(await cancel((await buyer()).userId, orderId)).toBe('missing');
    const submit = () => cancel(userId, orderId);
    expect(await Promise.all([submit(), submit()])).toEqual(['cancelled', 'cancelled']);
    expect(await submit()).toBe('cancelled');
    expect((await db.productVariant.findUniqueOrThrow({where: {id: variant.id}})).stock).toBe(variant.stock + 2);
    expect(await db.orderEvent.count({where: {orderId, kind: 'CANCELLED'}})).toBe(1);
    expect(await db.orderNotification.count({where: {orderId}})).toBe(0);
    expect((await readOrderHistory(db, userId, 'en', 1, orderId)).orders[0]).toMatchObject({
      status: 'CANCELLED', payment: 'VOIDED', items: [{quantity: 2, name: 'FM-20'}]});
  });

  it('rechecks payment and fulfillment after the pending receipt was opened', async () => {
    const {customerOrderStage} = await import('@/lib/orders');
    const {order, userId, variant} = await purchase();
    for (const [status, fulfillmentStatus, payment, stage] of [
      ['PLACED','UNFULFILLED','SIMULATED','PAID_DEMO'], ['PLACED','SHIPPED','PENDING','SHIPPED'],
      ['COMPLETED','DELIVERED','SIMULATED','DELIVERED'], ['COMPLETED','RETURNED','VOIDED','RETURNED'],
      ['COMPLETED','UNFULFILLED','PENDING','COMPLETED'], ['PLACED','UNFULFILLED','VOIDED','PLACED']
    ] as const) {
      await db.order.update({where: {id: order.id}, data: {status, fulfillmentStatus, payment: {update: {status: payment}}}});
      expect(customerOrderStage((await readOrderHistory(db, userId, 'en', 1, order.id)).orders[0])).toBe(stage);
      expect(await cancel(userId, order.id)).toBe('ineligible');
    }
    expect((await db.productVariant.findUniqueOrThrow({where: {id: variant.id}})).stock).toBe(variant.stock);
  });
});
