import {couponSavings} from './pricing/basket';
import {minorUnits, money, parseUsdToUah} from './pricing/money';
import {readCartCoupon, readCartPresentationBatch} from '@/app/actions/cart-presentation';
import type {StoreLocale} from '@/i18n/routing';
import {cartBatchSize, type CartSnapshot} from './cart';
import {cartTotals, type CartPresentation, type CartPresentationLine} from './cart-presentation';

export async function loadCartPresentation(expectedUser: string | null, locale: StoreLocale,
  cart: CartSnapshot, code = ''): Promise<CartPresentation | 'cartChanged'> {
  const lines: CartPresentationLine[] = [];
  let fxVersion: number | null | undefined;
  for (let offset = 0; offset < cart.lines.length; offset += cartBatchSize) {
    const batch = await readCartPresentationBatch(expectedUser, locale, {
      version: cart.version, lines: cart.lines.slice(offset, offset + cartBatchSize)
    });
    if (batch === 'cartChanged' || (fxVersion !== undefined && batch.fxVersion !== fxVersion)) return 'cartChanged';
    fxVersion = batch.fxVersion;
    lines.push(...batch.lines);
  }
  const totals = cartTotals(locale, lines);
  if (!code || !totals) return {lines, totals};
  const coupon = await readCartCoupon(expectedUser, code, fxVersion ?? null);
  if (coupon) {
    const eligible = minorUnits(totals.total);
    const currency = totals.total.currency;
    if (coupon.usdToUah || coupon.terms.minimumSubtotal.currency === currency) {
      try {
        const savings = couponSavings(eligible, coupon.terms, currency, coupon.usdToUah ? parseUsdToUah(coupon.usdToUah) : null);
        return {lines, totals: {...totals, total: money(currency, eligible - savings)}, couponDiscount: money(currency, savings)};
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'COUPON_INVALID') throw error;
      }
    }
  }
  return {lines, totals, invalidCoupon: true};
}
