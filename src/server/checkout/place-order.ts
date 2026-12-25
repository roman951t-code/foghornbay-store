import 'server-only';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {Prisma, type PrismaClient} from '@/generated/prisma/client';
import {idempotencyKey, orderRequest, type OrderRequest} from '@/lib/place-order';
import {shippingAddress} from '@/lib/checkout-quote';
import {addressMatches} from '@/lib/profile';
import {readProfile} from '@/server/account/profile';
import {calculateBasket, couponSavings} from '@/lib/pricing/basket';
import {minorUnits, money, parseUsdToUah} from '@/lib/pricing/money';
import {lockCart} from '@/server/cart/card-items';
import {eligibleCoupon} from '@/server/pricing/price-basket';
import {readCheckoutMerchandise} from './merchandise';
import {lookupCheckoutResult} from './lookup-checkout-result';
import {checkoutTransaction} from './transaction';

type Tx = Prisma.TransactionClient;
const errors = ['FORBIDDEN', 'QUOTE_EXPIRED', 'QUOTE_USED', 'QUOTE_CONFIRMATION_REQUIRED', 'CART_CHANGED',
  'PRICE_CHANGED', 'OUT_OF_STOCK', 'COUPON_INVALID', 'IDEMPOTENCY_CONFLICT', 'DETAILS_NOT_SAVED'] as const;
type OrderError = typeof errors[number];
type Result = {kind: 'placed' | 'replay'; orderId: string} | {kind: 'rejected'; code: OrderError};

async function place(tx: Tx, userId: string, key: string, hash: string, input: OrderRequest): Promise<Result> {
  // A successful retry also works after expiry, cart cleanup or starting another checkout.
  const previous = await lookupCheckoutResult(tx, userId, key, hash);
  if (previous.kind === 'replay') return previous;
  if (previous.kind === 'conflict') return {kind: 'rejected', code: previous.code};

  const cart = await lockCart(tx, userId, false);
  if (!cart) throw new Error('FORBIDDEN');
  const {customerId} = cart;
  const quote = await tx.checkoutQuote.findUnique({where: {id_customerId: {id: input.quoteId, customerId}},
    include: {draft: true, fxRate: {select: {usdToUah: true}}, items: {orderBy: {variantId: 'asc'}}}});
  if (!quote) throw new Error('FORBIDDEN');
  if (quote.consumedAt) throw new Error('QUOTE_USED');
  const [clock] = await tx.$queryRaw<{now: Date}[]>`SELECT clock_timestamp() AS now`;
  if (clock.now < quote.issuedAt || clock.now >= quote.expiresAt) throw new Error('QUOTE_EXPIRED');
  if (cart.version !== quote.cartVersion) throw new Error('CART_CHANGED');
  if (quote.draft?.confirmedRevision !== quote.revision || String(quote.revision) !== input.quoteRevision) {
    throw new Error('QUOTE_CONFIRMATION_REQUIRED');
  }

  // A different tab may have edited the profile since this checkout was saved.
  const profile = await readProfile(tx, userId);
  const address = shippingAddress.safeParse(quote.shippingAddress);
  if (!profile?.names.given || !profile.names.family || !address.success || !addressMatches(profile.address, address.data) ||
      [profile.names.given, profile.names.middle, profile.names.family].filter(Boolean).join(' ') !== input.recipientName ||
      profile.contacts.email !== (input.contactEmail ?? '') || profile.contacts.phone !== (input.contactPhone ?? '')) {
    throw new Error('DETAILS_NOT_SAVED');
  }

  const lines = await readCheckoutMerchandise(tx, customerId, quote.locale);
  if (!lines.length || lines.length !== quote.items.length) throw new Error('CART_CHANGED');
  const currency = quote.currency;
  const usdToUah = quote.fxRate.usdToUah.toFixed(8);
  const basket = calculateBasket({currency, usdToUah, shipping: money(currency, quote.shippingMinor),
    lines: lines.map(line => line.pricing)});
  for (const [index, {snapshot}] of lines.entries()) {
    const item = quote.items[index], priced = basket.lines[index];
    if (item.variantId !== snapshot.variantId || item.cartLineId !== snapshot.cartLineId ||
      item.cartLineVersion !== snapshot.cartLineVersion || item.quantity !== snapshot.quantity) throw new Error('CART_CHANGED');
    if (item.sku !== snapshot.sku || item.productName !== snapshot.productName || item.productId !== snapshot.productId
      || !isDeepStrictEqual(item.options, snapshot.options)) throw new Error('QUOTE_CONFIRMATION_REQUIRED');
    if (item.baseUnitUsdCents !== snapshot.baseUnitUsdCents || item.unitPriceMinor !== minorUnits(priced.unitPrice)
      || item.discountMinor !== minorUnits(priced.discount)) throw new Error('PRICE_CHANGED');
  }

  // Lock a shared coupon before stock. Serializable retries re-read usage after competing placements.
  if (quote.couponCode) {
    await tx.$queryRaw`SELECT code FROM "Coupon" WHERE code = ${quote.couponCode} FOR UPDATE`;
  }
  // Use the persisted quote as the purchase list and lock overlapping SKUs in a consistent order.
  const changed = await tx.$executeRaw`
    WITH demand AS MATERIALIZED (
      SELECT sku.id, item.quantity FROM "CheckoutItem" item
      JOIN "ProductVariant" sku ON sku.id = item."variantId"
      WHERE item."quoteId" = ${quote.id}::uuid ORDER BY sku.id FOR UPDATE OF sku
    )
    UPDATE "ProductVariant" sku SET stock = sku.stock - demand.quantity
    FROM demand WHERE sku.id = demand.id AND sku.stock >= demand.quantity`;
  if (changed !== quote.items.length) throw new Error('OUT_OF_STOCK');

  // The order trigger checks the actual placement clock. Check the coupon at that same instant.
  const order = await tx.order.create({data: {customerId, quoteId: quote.id, quoteRevision: quote.revision,
    recipientName: input.recipientName, contactEmail: input.contactEmail, contactPhone: input.contactPhone,
    idempotencyKey: key, payloadHash: hash, subtotalMinor: minorUnits(basket.subtotal),
    discountMinor: minorUnits(basket.lineDiscount) + quote.couponDiscountMinor,
    totalMinor: minorUnits(basket.total) - quote.couponDiscountMinor}, select: {id: true, placedAt: true}});
  if (quote.couponCode) {
    const terms = await eligibleCoupon(tx, quote.couponCode, order.placedAt, customerId, order.id);
    const eligible = minorUnits(basket.subtotal) - minorUnits(basket.lineDiscount);
    if (couponSavings(eligible, terms, currency, parseUsdToUah(usdToUah)) !== quote.couponDiscountMinor) {
      throw new Error('COUPON_INVALID');
    }
  }

  const removed = await tx.$executeRaw`
    DELETE FROM "CartLine" line USING "CheckoutItem" purchased
    WHERE purchased."quoteId" = ${quote.id}::uuid AND line."customerId" = ${customerId}::uuid
      AND line.id = purchased."cartLineId" AND line.version = purchased."cartLineVersion"`;
  if (removed !== quote.items.length) throw new Error('CART_CHANGED');
  await tx.orderNotification.create({data: {orderId: order.id, method: profile.notificationMethod}});
  return {kind: 'placed', orderId: order.id};
}

function payloadHash(input: OrderRequest) {
  return createHash('sha256').update(JSON.stringify([input.quoteId, input.quoteRevision, input.recipientName,
    input.contactEmail ?? null, input.contactPhone ?? null])).digest('hex');
}

export async function committedReceipt(db: Pick<PrismaClient, 'order'>, owner: string, key: unknown, body: unknown) {
  const operation = idempotencyKey.safeParse(key);
  const request = orderRequest.safeParse(body);
  if (!operation.success || !request.success) return null;
  const match = await lookupCheckoutResult(db, owner, operation.data, payloadHash(request.data));
  return match.kind === 'replay' ? match.orderId : null;
}

// Run only after a rejected placement has rolled back. The cart lock serializes this
// decision with placement and quote renewal, including retries from a second tab.
export async function reconcileRejectedOrder(db: Pick<PrismaClient, '$transaction'>, userId: string,
  keyInput: unknown, body: unknown) {
  const key = idempotencyKey.parse(keyInput);
  const input = orderRequest.parse(body);
  return checkoutTransaction(db, async tx => {
    const cart = await lockCart(tx, userId, false);
    const result = await lookupCheckoutResult(tx, userId, key, payloadHash(input));
    if (result.kind === 'replay') return result;
    if (!cart || result.kind === 'conflict') return {kind: 'unresolved'} as const;
    const {customerId} = cart;
    const draft = await tx.checkoutDraft.findUnique({where: {customerId},
      select: {quoteId: true, quote: {select: {revision: true, consumedAt: true}}}});
    if (!draft) return {kind: 'unresolved'} as const;

    // A replacement, used quote or newer revision already excludes this request.
    // Otherwise retire this revision so a delayed copy cannot commit after review.
    if (draft.quoteId === input.quoteId && !draft.quote.consumedAt && String(draft.quote.revision) === input.quoteRevision) {
      await tx.checkoutQuote.update({where: {id_customerId: {id: input.quoteId, customerId}},
        data: {revision: {increment: 1}}, select: {id: true}});
      await tx.checkoutDraft.update({where: {customerId}, data: {confirmedRevision: null}});
    }
    return {kind: 'not-placed'} as const;
  });
}

export async function placeOrder(db: Pick<PrismaClient, '$transaction'>, userId: string, keyInput: unknown, request: unknown): Promise<Result> {
  const key = idempotencyKey.parse(keyInput), input = orderRequest.parse(request);
  const hash = payloadHash(input);
  try {
    return await checkoutTransaction(db, tx => place(tx, userId, key, hash, input));
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    if (error.message === 'SKU_UNAVAILABLE' || error.message === 'INSUFFICIENT_STOCK') return {kind: 'rejected', code: 'OUT_OF_STOCK'};
    const code = errors.find(value => value === error.message);
    if (code) return {kind: 'rejected', code};
    // Expiry can be crossed while waiting for a database lock, after the early expiry check.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.message.includes('QUOTE_EXPIRED')) {
      return {kind: 'rejected', code: 'QUOTE_EXPIRED'};
    }
    throw error;
  }
}
