import type {Currency} from '@/generated/prisma/client';
import {convertedMinor, minorUnits, money, parseUsdToUah, roundHalfUp, type Money} from './money';

export type PricedSkuInput = {
  variantId: string; baseUnitUsdCents: number; quantity: number; markdownBps?: number; quantityOffer?: boolean;
};
export const quantityOfferMinimum = 2;
export const quantityOfferPercent = 10;
export type CouponTerms = {
  code: string;
  discount: {kind: 'percent'; basisPoints: number} | {kind: 'fixed'; amount: Money};
  minimumSubtotal: Money;
  maximumDiscount?: Money;
};

const maxInt = 2_147_483_647;

function percentage(amount: bigint, basisPoints: number, minimum: number) {
  if (!Number.isInteger(basisPoints) || basisPoints < minimum || basisPoints > 10_000) {
    throw new RangeError('Invalid discount in basis points.');
  }
  return roundHalfUp(amount * BigInt(basisPoints), 10_000n);
}

export function couponSavings(eligible: bigint, terms: CouponTerms, currency: Currency, rate: ReturnType<typeof parseUsdToUah> | null) {
  const denomination = terms.minimumSubtotal.currency;
  if (terms.discount.kind === 'fixed' && (terms.discount.amount.currency !== denomination || minorUnits(terms.discount.amount) === 0n)) {
    throw new RangeError('A fixed coupon must have a positive amount in its declared currency.');
  }
  if (terms.maximumDiscount && (terms.maximumDiscount.currency !== denomination || minorUnits(terms.maximumDiscount) === 0n)) {
    throw new RangeError('A coupon cap must be positive and use the declared currency.');
  }
  const minimum = convertedMinor(terms.minimumSubtotal, currency, rate);
  if (eligible < minimum) throw new Error('COUPON_INVALID');
  let saving = terms.discount.kind === 'percent'
    ? percentage(eligible, terms.discount.basisPoints, 1)
    : convertedMinor(terms.discount.amount, currency, rate);
  if (terms.maximumDiscount) {
    const cap = convertedMinor(terms.maximumDiscount, currency, rate);
    if (saving > cap) saving = cap;
  }
  if (saving > eligible) saving = eligible;
  if (saving === 0n) throw new Error('COUPON_INVALID');
  return saving;
}

function quantityUnitMinor(currentPrice: bigint) {
  return currentPrice - percentage(currentPrice, quantityOfferPercent * 100, 0);
}

export function quantityUnitPrice(price: Money) {
  return money(price.currency, quantityUnitMinor(minorUnits(price)));
}

export function skuLineAmounts(
  {baseUnitUsdCents, quantity, markdownBps = 0, quantityOffer}: Omit<PricedSkuInput, 'variantId'>,
  currency: Currency,
  rate: ReturnType<typeof parseUsdToUah> | null
) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > maxInt) throw new RangeError('Invalid SKU quantity.');
  if (!Number.isInteger(baseUnitUsdCents) || baseUnitUsdCents < 0 || baseUnitUsdCents > maxInt) throw new RangeError('Invalid base USD cents.');
  const baseUnit = money('USD', BigInt(baseUnitUsdCents));
  const unit = convertedMinor(baseUnit, currency, rate);
  const gross = unit * BigInt(quantity);
  // An ordinary markdown takes precedence at every quantity. Round a qualifying
  // tier per unit so the receipt matches the advertised price times the count.
  const quantityUnit = quantityOffer && markdownBps === 0 ? quantityUnitMinor(unit) : null;
  const discount = quantityUnit !== null && quantity >= quantityOfferMinimum
    ? gross - quantityUnit * BigInt(quantity) : percentage(gross, markdownBps, 0);
  return {baseUnit, unit, gross, discount, net: gross - discount, quantityUnit};
}

export function calculateBasket(input: {
  currency: Currency; usdToUah: string; lines: readonly PricedSkuInput[]; shipping: Money; coupon?: CouponTerms;
}) {
  const {currency, coupon} = input;
  if (input.shipping.currency !== currency) throw new RangeError('Shipping must be in the basket currency.');
  const shipping = minorUnits(input.shipping);
  const rate = parseUsdToUah(input.usdToUah);
  const seen = new Set<string>();
  let subtotal = 0n;
  let lineSavings = 0n;
  const lines = input.lines.map(line => {
    const {variantId, quantity} = line;
    if (!variantId || seen.has(variantId)) throw new RangeError('Expected one line per SKU.');
    seen.add(variantId);
    const {baseUnit, unit, gross, discount, net} = skuLineAmounts(line, currency, rate);
    subtotal += gross;
    lineSavings += discount;
    return {variantId, quantity, baseUnit, unitPrice: money(currency, unit), gross: money(currency, gross),
      discount: money(currency, discount), net: money(currency, net)};
  });
  const eligible = subtotal - lineSavings;
  const couponDiscount = coupon ? couponSavings(eligible, coupon, currency, rate) : 0n;
  return {
    currency, lines, subtotal: money(currency, subtotal), lineDiscount: money(currency, lineSavings),
    couponCode: coupon?.code ?? null, couponDiscount: money(currency, couponDiscount),
    discount: money(currency, lineSavings + couponDiscount), shipping: money(currency, shipping),
    total: money(currency, eligible - couponDiscount + shipping)
  };
}
