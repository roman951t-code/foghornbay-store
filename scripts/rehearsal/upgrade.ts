import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import type {PrismaClient} from '../../src/generated/prisma/client';
import {changeCartLine} from '../../src/server/cart/card-items';
import {checkoutQuote} from '../../src/server/checkout/checkout-quote';
import {placeOrder} from '../../src/server/checkout/place-order';
import {readProfile} from '../../src/server/account/profile';
import {readOrderHistory} from '../../src/server/orders/history';

// Keep a pre-checkout_profile buyer and queued receipt across migration 13.
// Only select columns available to both versions until the upgrade completes.
export async function legacyReceipt(db: PrismaClient) {
  const userId = randomUUID();
  const email = 'legacy@example.test';
  const locale = 'en';
  await db.user.create({data: {id: userId, email, name: 'Demo Buyer'}});
  const sku = await db.productVariant.findUniqueOrThrow({where: {sku: 'FB-ARS-GRA'}});
  assert.equal(await changeCartLine(db, userId, locale, {variantId: sku.id, quantity: 1, version: '0'}), 'added');
  const review = await checkoutQuote(db, userId, {kind: 'review', locale});
  assert.equal(review.kind, 'quote');
  const edit = await checkoutQuote(db, userId, {kind: 'edit', locale,
    changes: {address: {countryCode: 'UA', city: 'Kyiv', addressLine1: '1 Sample Street'}},
    seen: {id: review.id, revision: review.revision}});
  assert.equal(edit.kind, 'quote');
  const accepted = await checkoutQuote(db, userId, {kind: 'confirm', terms: true, privacy: true, locale, seen: {id: edit.id, revision: edit.revision}});
  assert.equal(accepted.kind, 'quote');
  assert.ok(accepted.confirmed);
  const {customerId} = await db.checkoutQuote.findUniqueOrThrow({where: {id: accepted.id}});
  // Freeze the original order contract independently of the current placement code.
  const key = randomUUID();
  const body = {quoteId: accepted.id, quoteRevision: accepted.revision, recipientName: 'Demo Buyer', contactEmail: email};
  const payloadHash = createHash('sha256').update(JSON.stringify([accepted.id, accepted.revision, 'Demo Buyer', email, null])).digest('hex');
  const orderId = await db.$transaction(async tx => {
    await tx.productVariant.update({where: {id: sku.id}, data: {stock: {decrement: 1}}});
    const order = await tx.order.create({data: {
      customerId, quoteId: accepted.id, quoteRevision: BigInt(accepted.revision),
      recipientName: 'Demo Buyer', contactEmail: email, idempotencyKey: key, payloadHash,
      subtotalMinor: 10900n, discountMinor: 545n, totalMinor: 10855n
    }});
    await tx.orderNotification.create({data: {orderId: order.id}, select: {orderId: true}});
    await tx.cartLine.deleteMany({where: {customerId}});
    return order.id;
  });
  const history = await readOrderHistory(db, userId, locale);
  assert.equal(history.orders[0].id, orderId);
  const committed = await db.checkoutDraft.findUniqueOrThrow({where: {customerId}});

  // A second, unfinished checkout carries only the legacy marker into the upgrade.
  const shopper = randomUUID();
  await db.user.create({data: {id: shopper, email: 'draft@example.test', name: 'Demo Buyer'}});
  assert.equal(await changeCartLine(db, shopper, locale, {variantId: sku.id, quantity: 1, version: '0'}), 'added');
  const open = await checkoutQuote(db, shopper, {kind: 'review', locale});
  assert.equal(open.kind, 'quote');
  const priced = await checkoutQuote(db, shopper, {kind: 'edit', locale, seen: {id: open.id, revision: open.revision},
    changes: {address: edit.address}});
  assert.equal(priced.kind, 'quote');
  const draft = await db.checkoutDraft.findFirstOrThrow({where: {quoteId: priced.id}});
  await db.checkoutDraft.update({where: {customerId: draft.customerId}, data: {confirmedRevision: BigInt(priced.revision)}});
  const readQuote = () => db.checkoutQuote.findUniqueOrThrow({where: {id: priced.id}, include: {items: true}});
  const snapshot = await readQuote();
  return async () => {
    assert.deepEqual(await db.checkoutDraft.findUniqueOrThrow({where: {customerId: draft.customerId}}), draft);
    assert.deepEqual(await readQuote(), snapshot);
    assert.deepEqual(await placeOrder(db, shopper, randomUUID(), {...body, quoteId: priced.id, quoteRevision: priced.revision}),
      {kind: 'rejected', code: 'QUOTE_CONFIRMATION_REQUIRED'});
    assert.deepEqual(await db.checkoutDraft.findUniqueOrThrow({where: {customerId}}), committed);
    assert.deepEqual(await placeOrder(db, userId, key, body), {kind: 'replay', orderId});
    assert.deepEqual(await readOrderHistory(db, userId, locale), history);
    const customer = await db.customer.findUniqueOrThrow({where: {id: customerId}});
    assert.deepEqual([customer.orderEmail, customer.orderPhone, customer.notificationMethod], [null, null, null]);
    assert.equal((await readProfile(db, userId))?.contacts.email, email);
    const queue = await db.orderNotification.findUniqueOrThrow({where: {orderId}});
    assert.deepEqual([queue.method, queue.deliveredAt], [null, null]);
    assert.equal((await db.productVariant.findUniqueOrThrow({where: {id: sku.id}})).stock, sku.stock - 1);
  };
}
