import type {StoreLocale} from '@/i18n/routing';
import type {CartLine} from './cart';
import {currencyForLocale, fitsMinorUnits, minorUnits, money, roundHalfUp, type Money} from './pricing/money';

export type CartPresentationLine = CartLine & {
  name: string | null;
  slug: string | null;
  sku: string | null;
  variantLabel: string | null;
  image: {url: string; alt: string} | null;
  stock: number;
  unitPrice: Money | null;
  markdownBps: number;
  quantityPrice?: Money;
  lineTotal: Money | null;
  status: 'available' | 'insufficientStock' | 'unavailable' | 'unpriced';
};

export type CartPresentation = {
  couponDiscount?: Money;
  invalidCoupon?: boolean;
  lines: CartPresentationLine[];
  totals: {subtotal: Money; discount: Money; total: Money} | null;
};

export function saleUnitPrice({unitPrice, markdownBps}: Pick<CartPresentationLine, 'unitPrice' | 'markdownBps'>) {
  if (!unitPrice) return null;
  const regular = minorUnits(unitPrice);
  return money(unitPrice.currency, regular - roundHalfUp(regular * BigInt(markdownBps), 10_000n));
}

export function cartTotals(locale: StoreLocale, lines: CartPresentationLine[]): CartPresentation['totals'] {
  const currency = currencyForLocale(locale);
  let subtotal = 0n, total = 0n;
  for (const line of lines) {
    if (line.status !== 'available' || !line.unitPrice || !line.lineTotal) return null;
    subtotal += minorUnits(line.unitPrice) * BigInt(line.quantity);
    total += minorUnits(line.lineTotal);
  }
  if (!fitsMinorUnits(subtotal)) return null;
  return {subtotal: money(currency, subtotal), discount: money(currency, subtotal - total), total: money(currency, total)};
}
