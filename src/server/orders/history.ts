import 'server-only';
import {z} from 'zod';
import type {PrismaClient, StoreLocale} from '@/generated/prisma/client';
import {money} from '@/lib/pricing/money';
import {shippingAddress} from '@/lib/checkout-quote';
import type {OrderHistory} from '@/lib/orders';
import {publishedProduct} from '@/server/catalog/published-product';
import {cabinetPageSize} from '@/lib/cabinet-pages';
import {readSavedOptionLabels} from './saved-options';

export async function readOrderHistory(db: Pick<PrismaClient, '$transaction'>, userId: string, locale: StoreLocale,
  requestedPage = 1, orderId?: string, size = 10): Promise<OrderHistory> {
  const pageSize = cabinetPageSize(size, 10);
  const empty = {orders: [], page: 1, pages: 1};
  if (orderId !== undefined && !z.uuid().safeParse(orderId).success) return empty;
  return db.$transaction(async tx => {
    const where = {customer: {userId}, ...(orderId && {id: orderId})};
    const count = orderId ? 1 : await tx.order.count({where});
    const pages = Math.max(1, Math.ceil(count / pageSize));
    const page = Number.isSafeInteger(requestedPage) ? Math.max(1, Math.min(requestedPage, pages)) : 1;
    const orders = await tx.order.findMany({where, orderBy: [{placedAt: 'desc'}, {id: 'desc'}], skip: (page - 1) * pageSize, take: pageSize,
      select: {id: true, placedAt: true, status: true, fulfillmentStatus: true, payment: {select: {status: true}},
        recipientName: true, contactEmail: true, contactPhone: true, subtotalMinor: true, discountMinor: true, totalMinor: true,
        quote: {select: {currency: true, shippingMinor: true, shippingMethod: true, shippingAddress: true, couponCode: true, couponDiscountMinor: true}},
        items: {orderBy: [{sku: 'asc'}, {variantId: 'asc'}], select: {productName: true, productId: true, variantId: true,
          sku: true, options: true, quantity: true, unitPriceMinor: true, discountMinor: true}}}});
    // Photos are optional live decoration. The receipt text and amounts always come from the frozen order.
    const ids = [...new Set(orders.flatMap(order => order.items.map(item => item.productId)))];
    const products = ids.length ? await tx.product.findMany({where: {id: {in: ids}, ...publishedProduct(locale)},
      select: {id: true, slug: true, media: {select: {url: true}, orderBy: [{sortOrder: 'asc'}, {id: 'asc'}], take: 1}}}) : [];
    const optionLabels = await readSavedOptionLabels(tx, orders.flatMap(order => order.items.map(item => item.options)), locale);
    const published = new Map(products.map(product => [product.id, product]));
    const regions = new Intl.DisplayNames(locale, {type: 'region'});
    return {page, pages, orders: orders.map(order => {
      const {currency} = order.quote;
      const address = shippingAddress.safeParse(order.quote.shippingAddress);
      return {id: order.id, placedAt: order.placedAt.toISOString(), status: order.status, fulfillment: order.fulfillmentStatus,
        payment: order.payment?.status ?? null, shippingMethod: order.quote.shippingMethod,
        recipient: order.recipientName, email: order.contactEmail, phone: order.contactPhone,
        countryName: address.success ? regions.of(address.data.countryCode) ?? address.data.countryCode : null,
        address: address.success ? address.data : null, subtotal: money(currency, order.subtotalMinor),
        discount: money(currency, order.discountMinor),
        itemDiscount: money(currency, order.items.reduce((sum, item) => sum + item.discountMinor, 0n)),
        couponDiscount: money(currency, order.quote.couponDiscountMinor), shipping: money(currency, order.quote.shippingMinor), total: money(currency, order.totalMinor),
        coupon: order.quote.couponCode, items: order.items.map(item => ({
          productId: item.productId, productSlug: published.get(item.productId)?.slug ?? null, variantId: item.variantId,
          name: item.productName, sku: item.sku, quantity: item.quantity, image: published.get(item.productId)?.media[0]?.url ?? null,
          options: optionLabels(item.options),
          unit: money(currency, item.unitPriceMinor), discount: money(currency, item.discountMinor),
          amount: money(currency, item.unitPriceMinor * BigInt(item.quantity) - item.discountMinor)
        }))};
    })};
  }, {isolationLevel: 'RepeatableRead'});
}
