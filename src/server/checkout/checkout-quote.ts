import 'server-only';
import {isDeepStrictEqual} from 'node:util';
import {Prisma, type CheckoutItem, type PrismaClient} from '@/generated/prisma/client';
import {checkoutQuoteRequest, shippingAddress, type CheckoutQuoteRequest} from '@/lib/checkout-quote';
import {defaultCarrier, demoRatesUsd, isDeliveryCarrier} from '@/lib/delivery';
import {readCheckoutMerchandise} from './merchandise';
import {calculateBasket} from '@/lib/pricing/basket';
import {convertedMinor, currencyForLocale, minorUnits, money, parseUsdToUah} from '@/lib/pricing/money';
import {checkoutTransaction} from './transaction';
import {lockCart} from '@/server/cart/card-items';
import {readVariantLabels} from '@/server/catalog/published-product';
import {readExchangeRate} from '@/server/pricing/exchange-rates';
import {eligibleCoupon} from '@/server/pricing/price-basket';

type Tx = Prisma.TransactionClient;
type Clock = () => Date;

// Reprice a saved coupon when the cart changes. A newly entered, ineligible code rejects just the edit.
async function priceWithCoupon(tx: Tx, basket: Parameters<typeof calculateBasket>[0], code: string | null,
  customerId: string, now: Date, enteringCode: boolean) {
  if (code) {
    try {
      const coupon = await eligibleCoupon(tx, code, now, customerId);
      return calculateBasket({...basket, coupon});
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'COUPON_INVALID' || enteringCode) throw error;
    }
  }
  return calculateBasket(basket);
}

type Snapshot = Omit<CheckoutItem, 'quoteId' | 'orderId'>;

async function syncItems(tx: Tx, quoteId: string, previous: Snapshot[], snapshots: (Snapshot & {options: Prisma.JsonObject})[]) {
  const remaining = new Map(previous.map(item => [item.variantId, item]));
  const insert = [];
  let basePriceChanged = false;
  for (const item of snapshots) {
    const old = remaining.get(item.variantId);
    if (isDeepStrictEqual(old, item)) remaining.delete(item.variantId);
    else {
      insert.push({...item, quoteId});
      if (old && old.baseUnitUsdCents !== item.baseUnitUsdCents) basePriceChanged = true;
    }
  }
  // In one transaction replace changed lines and remove lines that left the cart.
  if (remaining.size) await tx.checkoutItem.deleteMany({where: {quoteId, variantId: {in: [...remaining.keys()]}}});
  if (insert.length) await tx.checkoutItem.createMany({data: insert});
  return basePriceChanged;
}

async function updateQuote(tx: Tx, userId: string, request: CheckoutQuoteRequest, clock?: Clock) {
  const cart = await lockCart(tx, userId, false);
  if (!cart) throw new Error('EMPTY_CART');
  const {customerId} = cart;
  const draft = await tx.checkoutDraft.findUnique({where: {customerId},
    include: {quote: {include: {items: {omit: {quoteId: true, orderId: true}}}}}});
  const prior = draft && !draft.quote.consumedAt ? draft.quote : null;
  if (request.kind !== 'review' && (prior?.id !== request.seen.id || String(prior.revision) !== request.seen.revision)) {
    return {kind: 'conflict'} as const;
  }

  const now = clock ? clock() : (await tx.$queryRaw<{now: Date}[]>`SELECT clock_timestamp() AS now`)[0].now;
  const {locale} = request;
  const currency = currencyForLocale(locale);
  const renewed = !prior ? 'issued' : prior.locale !== locale ? 'localeChanged'
    : now < prior.issuedAt || now >= prior.expiresAt ? 'expired' : null;
  const lines = await readCheckoutMerchandise(tx, customerId, locale, true);
  if (!lines.length) throw new Error('EMPTY_CART');
  const fx = await readExchangeRate(tx, renewed ? undefined : prior?.fxVersion);
  if (!fx) throw new Error('FX_RATE_MISSING');

  const changes = request.kind === 'edit' ? request.changes : {};
  const address = changes.address !== undefined ? changes.address : shippingAddress.nullable().parse(prior?.shippingAddress ?? null);
  const carrier = changes.carrier ?? (isDeliveryCarrier(prior?.shippingMethod) ? prior.shippingMethod : defaultCarrier);
  const code = changes.couponCode !== undefined ? changes.couponCode : prior?.couponCode ?? null;
  // Fixed demo delivery in USD, converted with the same locked rate as the merchandise.
  const deliveryUsd = !address ? 0 : address.countryCode === 'UA' ? demoRatesUsd.domestic : demoRatesUsd.international;
  const shipping = money(currency, convertedMinor(money('USD', BigInt(deliveryUsd) * 100n), currency, parseUsdToUah(fx.usdToUah)));
  const priced = await priceWithCoupon(tx, {currency, usdToUah: fx.usdToUah,
    lines: lines.map(line => line.pricing), shipping}, code,
    customerId, now, changes.couponCode != null);
  const header = {cartVersion: cart.version, shippingAddress: address ?? Prisma.DbNull,
    shippingMethod: carrier, shippingMinor: minorUnits(shipping),
    couponCode: priced.couponCode, couponDiscountMinor: minorUnits(priced.couponDiscount)};

  let quote;
  if (!prior || renewed) {
    quote = await tx.checkoutQuote.create({data: {...header, customerId, locale, currency, fxVersion: fx.version, issuedAt: now}});
  } else {
    quote = prior;
    if (prior.cartVersion !== header.cartVersion || !isDeepStrictEqual(prior.shippingAddress, address)
      || prior.shippingMethod !== header.shippingMethod || prior.shippingMinor !== header.shippingMinor
      || prior.couponCode !== header.couponCode || prior.couponDiscountMinor !== header.couponDiscountMinor) {
      await tx.checkoutQuote.update({where: {id: prior.id}, data: header});
    }
  }
  const snapshots = lines.map(({snapshot}, index) => ({...snapshot,
    unitPriceMinor: minorUnits(priced.lines[index].unitPrice), discountMinor: minorUnits(priced.lines[index].discount)}));
  const basePriceChanged = await syncItems(tx, quote.id, prior && !renewed ? prior.items : [], snapshots);

  // Only a validated confirm carries both acknowledgements. Bind them to this owner's exact offer.
  const {revision} = await tx.checkoutQuote.findUniqueOrThrow({where: {id: quote.id}, select: {revision: true}});
  const revisionText = String(revision);
  let confirmed = !renewed && draft?.confirmedRevision === revision;
  if (request.kind === 'confirm' && quote.id === request.seen.id && revisionText === request.seen.revision) {
    if (!address) throw new Error('ADDRESS_REQUIRED');
    confirmed = true;
  }
  const pointer = {quoteId: quote.id, confirmedRevision: confirmed ? revision : null};
  if (!draft) await tx.checkoutDraft.create({data: {customerId, ...pointer}});
  else if (draft.quoteId !== quote.id || draft.confirmedRevision !== pointer.confirmedRevision) {
    await tx.checkoutDraft.update({where: {customerId}, data: pointer});
    if (prior && renewed) await tx.checkoutQuote.delete({where: {id: prior.id}});
  }

  const labels = await readVariantLabels(tx, snapshots.map(item => item.variantId), locale);
  const reason = renewed ?? (basePriceChanged ? 'priceChanged' : code && !priced.couponCode ? 'couponRemoved'
    : prior?.revision !== revision ? 'updated' : 'unchanged');
  return {kind: 'quote', reason, confirmed, id: quote.id, revision: revisionText, cartVersion: String(cart.version),
    locale, fx, issuedAt: quote.issuedAt.toISOString(), expiresAt: quote.expiresAt.toISOString(), address, carrier, ...priced,
    lines: priced.lines.map((line, index) => ({...line, name: snapshots[index].productName, sku: snapshots[index].sku,
      variantLabel: labels.get(line.variantId) ?? null, slug: lines[index].slug, image: lines[index].image,
      options: snapshots[index].options}))} as const;
}

const rejected = new Set(['EMPTY_CART', 'SKU_UNAVAILABLE', 'INSUFFICIENT_STOCK', 'FX_RATE_MISSING', 'COUPON_INVALID', 'ADDRESS_REQUIRED']);

export async function checkoutQuote(db: Pick<PrismaClient, '$transaction'>, userId: string, input: unknown, clock?: Clock) {
  const parsed = checkoutQuoteRequest.safeParse(input);
  if (!parsed.success) {
    // Older tabs submit a valid quote reference without the two required acknowledgements.
    if (parsed.error.issues.every(issue => issue.path[0] === 'terms' || issue.path[0] === 'privacy')) {
      return {kind: 'rejected', code: 'QUOTE_CONFIRMATION_REQUIRED'} as const;
    }
    throw parsed.error;
  }
  try {
    return await checkoutTransaction(db, tx => updateQuote(tx, userId, parsed.data, clock));
  } catch (error) {
    if (error instanceof Error && rejected.has(error.message)) return {kind: 'rejected', code: error.message} as const;
    throw error;
  }
}
