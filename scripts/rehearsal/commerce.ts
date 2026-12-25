import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {PrismaClient, StoreLocale} from '../../src/generated/prisma/client';
import {editProfile, forCheckout, readProfile} from '../../src/server/account/profile';
import {changeCartLine} from '../../src/server/cart/card-items';
import {checkoutQuote} from '../../src/server/checkout/checkout-quote';
import {placeOrder} from '../../src/server/checkout/place-order';
import {readOrderSuccess} from '../../src/server/checkout/success';
import {attributes as en} from '../../prisma/fixtures/demo/catalog.en.json';
import {attributes as uk} from '../../prisma/fixtures/demo/catalog.uk.json';
import {cancelPendingOrder} from '../../src/server/orders/cancel';
import {readExchangeRate} from '../../src/server/pricing/exchange-rates';

const sku = 'FB-ARS-GRA';
const couponCode = 'DEMO10';
const address = {countryCode: 'UA', city: 'Kyiv', addressLine1: '1 Demo Street'};

function variant(db: PrismaClient) {
  return db.productVariant.findUniqueOrThrow({where: {sku}, select: {id: true, stock: true, priceUsdCents: true}});
}

async function couponUses(db: PrismaClient) {
  const {erasedUses} = await db.coupon.findUniqueOrThrow({where: {code: couponCode}});
  const receipts = await db.order.count({where: {quote: {couponCode, couponDiscountMinor: {gt: 0n}}}});
  return {erasedUses, total: receipts + erasedUses};
}

function receipt(db: PrismaClient, id: string) {
  return db.order.findUniqueOrThrow({where: {id}, include: {
    quote: true, items: true, events: true, payment: true, notification: true
  }});
}

async function purchase(db: PrismaClient, variantId: string, locale: StoreLocale) {
  const userId = randomUUID();
  const email = userId + '@example.test';
  const expiresAt = new Date(Date.now() + 3_600_000);
  await db.user.create({data: {id: userId, email, name: 'Demo Buyer', emailVerified: true,
    sessions: {create: {id: randomUUID(), token: randomUUID(), expiresAt}}}});
  await db.verification.create({data: {id: randomUUID(), identifier: 'sign-in-otp-' + email, value: randomUUID(), expiresAt}});

  // Exercise the actual saved-profile, quote and receipt paths under the application role.
  const quantity = locale === 'uk' ? 1 : 2;
  assert.equal(await changeCartLine(db, userId, locale, {variantId, quantity, version: '0'}), 'added');
  const profile = await readProfile(db, userId);
  assert.ok(profile);
  const saved = await editProfile(db, userId, {kind: 'checkout', revision: forCheckout(profile).revision, details: {
    names: {given: 'Demo', family: 'Buyer', middle: ''}, contacts: {email, phone: ''},
    fields: {...address, region: '', postalCode: '', addressLine2: ''}
  }});
  assert.equal(saved.status, 'saved');
  const review = await checkoutQuote(db, userId, {kind: 'review', locale});
  assert.equal(review.kind, 'quote');
  const edited = await checkoutQuote(db, userId, {kind: 'edit', locale, changes: {address, couponCode},
    seen: {id: review.id, revision: review.revision}});
  assert.equal(edited.kind, 'quote');
  const accepted = await checkoutQuote(db, userId, {kind: 'confirm', terms: true, privacy: true, locale,
    seen: {id: edited.id, revision: edited.revision}});
  assert.equal(accepted.kind, 'quote');
  assert.ok(accepted.confirmed);
  const label = (locale === 'uk' ? uk : en).finish.values.graphite;
  assert.equal(accepted.lines[0].variantLabel, label);
  assert.equal(accepted.fx.usdToUah, '40.00000000');
  const request = {quoteId: accepted.id, quoteRevision: accepted.revision, recipientName: 'Demo Buyer', contactEmail: email};
  const key = randomUUID();
  const placed = await placeOrder(db, userId, key, request);
  assert.equal(placed.kind, 'placed');
  const order = await receipt(db, placed.orderId);
  const confirmation = await readOrderSuccess(db, userId, order.id, locale);
  assert.deepEqual(confirmation?.items.map(item => [item.sku, item.variantLabel, item.quantity]), [[sku, label, quantity]]);
  // The 5% markdown replaces the quantity offer. DEMO10 is capped at USD 15 before domestic shipping.
  assert.deepEqual([order.quote.currency, order.subtotalMinor, order.discountMinor, order.quote.shippingMinor, order.totalMinor],
    locale === 'uk' ? ['UAH', 436000n, 63220n, 20000n, 392780n] : ['USD', 21800n, 2590n, 500n, 19710n]);
  assert.equal(order.items[0].discountMinor, locale === 'uk' ? 21800n : 1090n);
  assert.equal(order.quote.couponCode, couponCode);
  assert.equal(order.quote.fxVersion, accepted.fx.version);
  assert.deepEqual(order.items.map(item => [item.sku, item.quantity, item.options]), [[sku, quantity, {finish: 'graphite'}]]);
  assert.equal(order.payment?.status, 'PENDING');
  assert.deepEqual(order.events.map(event => event.kind), ['PLACED']);
  assert.equal(order.notification?.method, 'email');
  assert.equal(order.notification.deliveredAt, null);
  return {userId, orderId: order.id, key, request, order, fx: accepted.fx};
}

export async function prepareOrders(db: PrismaClient) {
  const initial = await variant(db);
  assert.equal(initial.priceUsdCents, 10900);
  assert.ok(initial.stock >= 3);
  const before = await couponUses(db);
  const survivor = await purchase(db, initial.id, 'uk');
  const erased = await purchase(db, initial.id, 'en');
  return {survivor, erased, erasedId: erased.userId, initial, before};
}

export type ReceiptProof = Awaited<ReturnType<typeof prepareOrders>>;

async function replay(db: PrismaClient, proof: ReceiptProof['survivor']) {
  const {userId, orderId, key, request, order, fx} = proof;
  assert.deepEqual(await placeOrder(db, userId, key, request), {kind: 'replay', orderId});
  assert.deepEqual(await receipt(db, orderId), order);
  assert.deepEqual(await readExchangeRate(db, order.quote.fxVersion), fx);
  assert.equal(await db.order.count({where: {customerId: order.customerId}}), 1);
}

export async function verifyOrders(db: PrismaClient, proof: ReceiptProof) {
  const {survivor, erased, initial, before} = proof;
  for (const buyer of [survivor, erased]) {
    await replay(db, buyer);
    assert.equal(await db.session.count({where: {userId: buyer.userId}}), 1);
    assert.equal(await db.verification.count({where: {identifier: 'sign-in-otp-' + buyer.request.contactEmail}}), 1);
  }
  assert.deepEqual(await variant(db), {...initial, stock: initial.stock - 3});
  assert.deepEqual(await couponUses(db), {...before, total: before.total + 2});
}

// Run only after invalidating restored credentials and replaying the post-backup erasure.
export async function verifyRecovery(db: PrismaClient, proof: ReceiptProof) {
  const {survivor, erased, initial, before} = proof;
  assert.equal(await db.session.count(), 0);
  assert.equal(await db.verification.count(), 0);
  assert.equal(await db.user.count({where: {id: erased.userId}}), 0);
  assert.equal(await db.customer.count({where: {id: erased.order.customerId}}), 0);
  assert.equal(await db.customerAddress.count({where: {customerId: erased.order.customerId}}), 0);
  assert.equal(await db.checkoutQuote.count({where: {id: erased.order.quoteId}}), 0);
  assert.equal(await db.order.count({where: {id: erased.orderId}}), 0);
  assert.equal(await db.orderNotification.count({where: {orderId: erased.orderId}}), 0);
  await replay(db, survivor);
  assert.deepEqual(await variant(db), {...initial, stock: initial.stock - 3});
  assert.deepEqual(await couponUses(db), {erasedUses: before.erasedUses + 1, total: before.total + 2});

  // Repeating cancellation must release only the surviving order's one unit, exactly once.
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal(await cancelPendingOrder(db, survivor.userId, survivor.orderId), 'cancelled');
    assert.equal((await variant(db)).stock, initial.stock - 2);
  }
  const cancelled = await receipt(db, survivor.orderId);
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(cancelled.payment?.status, 'VOIDED');
  assert.equal(cancelled.notification, null);
  assert.equal(cancelled.events.filter(event => event.kind === 'CANCELLED').length, 1);
}
