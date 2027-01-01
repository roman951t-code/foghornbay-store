import 'server-only';
import type {Prisma, PrismaClient, StoreLocale} from '@/generated/prisma/client';
import {calculateBasket, quantityOfferMinimum, type CouponTerms} from '@/lib/pricing/basket';
import {quantityRules} from './quantity-offer';
import {currencyForLocale, money, type Money} from '@/lib/pricing/money';
import {publishedProduct} from '@/server/catalog/published-product';
import {readExchangeRate} from './exchange-rates';

type BasketRequest = {
  locale: StoreLocale;
  lines: readonly {variantId: string; quantity: number}[];
  shipping?: Money; // Supplied by server-side shipping rules.
  couponCode?: string;
  customerId?: string; // Resolved from the session by the caller.
  fxVersion?: number;
  at?: Date;
};

function normalizedCode(input: string) {
  const code = input.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(code)) throw new Error('COUPON_INVALID');
  return code.toUpperCase();
}

export async function eligibleCoupon(tx: Prisma.TransactionClient, code: string, at: Date, customerId?: string, currentOrderId?: string): Promise<CouponTerms> {
  const coupon = await tx.coupon.findUnique({where: {code}});
  if (!coupon?.enabled || (coupon.startsAt && at < coupon.startsAt) || (coupon.endsAt && at >= coupon.endsAt)) {
    throw new Error('COUPON_INVALID');
  }
  // At placement the new receipt already has its database timestamp. Count only prior redemptions.
  const orders = {...(currentOrderId ? {id: {not: currentOrderId}} : {}), quote: {couponCode: code, couponDiscountMinor: {gt: 0n}}};
  if (coupon.maxUses !== null && coupon.erasedUses + await tx.order.count({where: orders}) >= coupon.maxUses) throw new Error('COUPON_INVALID');
  if (coupon.maxUsesPerCustomer !== null && (!customerId ||
    await tx.order.count({where: {...orders, customerId}}) >= coupon.maxUsesPerCustomer)) throw new Error('COUPON_INVALID');
  const {currency} = coupon;
  let discount: CouponTerms['discount'];
  if (coupon.fixedMinor !== null) discount = {kind: 'fixed', amount: money(currency, coupon.fixedMinor)};
  else if (coupon.percentBps !== null) discount = {kind: 'percent', basisPoints: coupon.percentBps};
  else throw new Error('COUPON_INVALID');
  return {code, discount, minimumSubtotal: money(currency, coupon.minimumSubtotalMinor),
    maximumDiscount: coupon.maxDiscountMinor === null ? undefined : money(currency, coupon.maxDiscountMinor)};
}

export async function priceBasket(db: PrismaClient, input: BasketRequest) {
  const {locale, customerId} = input;
  const currency = currencyForLocale(locale);
  const at = input.at ?? new Date();
  if (!Number.isFinite(at.getTime())) throw new RangeError('Invalid pricing time.');
  const code = input.couponCode === undefined ? undefined : normalizedCode(input.couponCode);
  const lines = input.lines.map(({variantId, quantity}) => {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(variantId)) throw new RangeError('Invalid SKU ID.');
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 2_147_483_647) throw new RangeError('Invalid SKU quantity.');
    return {variantId: variantId.toLowerCase(), quantity};
  });
  const ids = lines.map(line => line.variantId);
  if (new Set(ids).size !== ids.length) throw new RangeError('Expected one line per SKU.');

  return db.$transaction(async tx => {
    const fx = await readExchangeRate(tx, input.fxVersion);
    if (!fx) throw new Error('FX_RATE_MISSING');
    const variants = await tx.productVariant.findMany({
      where: {id: {in: ids}, product: publishedProduct(locale)},
      select: {id: true, stock: true, priceUsdCents: true, product: {select: {slug: true}}, markdown: {select: {basisPoints: true}}}
    });
    const participates=await quantityRules(tx,ids);
    const byId = new Map(variants.map(row => [row.id, row]));
    const pricedLines = lines.map(({variantId, quantity}) => {
      const variant = byId.get(variantId);
      if (!variant) throw new Error('SKU_UNAVAILABLE');
      return {variantId, quantity, baseUnitUsdCents: variant.priceUsdCents, markdownBps: variant.markdown?.basisPoints,
        quantityOffer: variant.stock >= quantityOfferMinimum && participates(variant.id,variant.product.slug)};
    });
    const coupon = code ? await eligibleCoupon(tx, code, at, customerId) : undefined;
    return {locale, fx, ...calculateBasket({currency, usdToUah: fx.usdToUah, lines: pricedLines,
      shipping: input.shipping ?? money(currency, 0n), coupon})};
  }, {isolationLevel: 'RepeatableRead'});
}
