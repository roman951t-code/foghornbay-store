import 'server-only';
import {z} from 'zod';
import type {PrismaClient, StoreLocale} from '@/generated/prisma/client';
import type {OrderReceipt} from '@/lib/checkout-view';
import {isDeliveryCarrier} from '@/lib/delivery';
import {money} from '@/lib/pricing/money';
import {readSavedOptionLabels} from '@/server/orders/saved-options';

export async function readOrderSuccess(db: Pick<PrismaClient, 'order' | 'attributeValue'>, userId: string, orderId: string,
  locale: StoreLocale): Promise<OrderReceipt | null> {
  if (!z.uuid().safeParse(orderId).success) return null;
  const order = await db.order.findFirst({where: {id: orderId, customer: {userId}},
    select: {id: true, quoteId: true, placedAt: true, subtotalMinor: true, totalMinor: true, discountMinor: true,
      quote: {select: {currency: true, shippingMinor: true, shippingMethod: true}},
      items: {orderBy: {sku: 'asc'}, select: {sku: true, productName: true, options: true, quantity: true, unitPriceMinor: true, discountMinor: true}}}});
  if (!order) return null;
  const optionLabels = await readSavedOptionLabels(db, order.items.map(item => item.options), locale);
  const {currency} = order.quote;
  return {id: order.id, quoteId: order.quoteId, placedAt: order.placedAt.toISOString(),
    carrier: isDeliveryCarrier(order.quote.shippingMethod) ? order.quote.shippingMethod : null,
    subtotal: money(currency, order.subtotalMinor), total: money(currency, order.totalMinor),
    discount: money(currency, order.discountMinor), shipping: money(currency, order.quote.shippingMinor),
    items: order.items.map(item => ({name: item.productName, sku: item.sku, variantLabel: optionLabels(item.options).join(' · ') || null, quantity: item.quantity,
      amount: money(currency, item.unitPriceMinor * BigInt(item.quantity) - item.discountMinor)}))};
}
