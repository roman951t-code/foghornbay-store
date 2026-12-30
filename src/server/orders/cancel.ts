import 'server-only';
import {z} from 'zod';
import type {PrismaClient} from '@/generated/prisma/client';
import {customerOrderStage, type CancellationResult} from '@/lib/orders';
import {checkoutTransaction} from '@/server/checkout/transaction';

export async function cancelPendingOrder(
  db: Pick<PrismaClient, '$transaction'>, userId: string, orderId: string
): Promise<CancellationResult> {
  if (!z.uuid().safeParse(orderId).success) return 'missing';
  return checkoutTransaction(db, async tx => {
    const order = await tx.order.findFirst({where: {id: orderId, customer: {userId}},
      select: {status: true, fulfillmentStatus: true, payment: {select: {status: true}},
        items: {orderBy: {variantId: 'asc'}, select: {productId: true, variantId: true, quantity: true}}}});
    if (!order) return 'missing';
    if (order.status === 'CANCELLED') return 'cancelled';
    if (customerOrderStage({status: order.status, fulfillment: order.fulfillmentStatus, payment: order.payment?.status ?? null}) !== 'PENDING') {
      return 'ineligible';
    }
    // Concurrent changes to either lifecycle row force a serializable retry before stock can be released.
    await tx.order.update({where: {id: orderId}, data: {status: 'CANCELLED'}});
    await tx.orderPayment.update({where: {orderId}, data: {status: 'VOIDED'}});
    for (const item of order.items) {
      await tx.productVariant.updateMany({where: {id: item.variantId, productId: item.productId}, data: {stock: {increment: item.quantity}}});
    }
    await tx.orderEvent.create({data: {orderId, kind: 'CANCELLED'}});
    await tx.orderNotification.deleteMany({where: {orderId, deliveredAt: null}});
    return 'cancelled';
  });
}
