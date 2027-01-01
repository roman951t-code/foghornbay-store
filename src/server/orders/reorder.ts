import 'server-only';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {PrismaClient, StoreLocale} from '@/generated/prisma/client';
import {maxCartQuantity} from '@/lib/cart';
import type {ReorderedLine, ReorderResult} from '@/lib/orders';
import {saleUnitPrice} from '@/lib/cart-presentation';
import {quantityOfferMinimum, quantityUnitPrice} from '@/lib/pricing/basket';
import {lockCart, putLine, readCartOffers} from '@/server/cart/card-items';

export async function reorder(db: Pick<PrismaClient, '$transaction'>, userId: string, locale: StoreLocale,
  orderId: string, attemptId: string): Promise<ReorderResult> {
  if (!z.uuid().safeParse(orderId).success || !z.uuid().safeParse(attemptId).success) return {status: 'missing'};
  return db.$transaction(async tx => {
    const cart = await lockCart(tx, userId, false);
    if (!cart) return {status: 'missing'};
    const {customerId} = cart;
    const order = await tx.order.findFirst({where: {id: orderId, customerId},
      select: {items: {orderBy: {variantId: 'asc'}, select: {variantId: true, sku: true, quantity: true}}}});
    if (!order) return {status: 'missing'};
    const payloadHash = createHash('sha256').update(JSON.stringify(['reorder', orderId, locale])).digest('hex');
    const previous = await tx.cartTransfer.findUnique({where: {id: attemptId}});
    if (previous) {
      if (previous.customerId !== customerId || previous.payloadHash !== payloadHash) return {status: 'conflict'};
      return {status: 'applied', lines: previous.applied as unknown as ReorderedLine[]};
    }
    const ids = order.items.map(line => line.variantId);
    const offers = await readCartOffers(tx, locale, ids, new Map(order.items.map(item => [item.variantId, item.sku])));
    const existing = await tx.cartLine.findMany({where: {customerId, variantId: {in: ids}}, select: {variantId: true, quantity: true}});
    const quantities = new Map(existing.map(item => [item.variantId, item.quantity]));
    const lines: ReorderedLine[] = order.items.map(({variantId, sku, quantity}) => {
      const offer = offers.get(variantId);
      const current = quantities.get(variantId) ?? 0;
      const available = !!offer?.unitPrice;
      const room = available ? Math.max(0, Math.min(offer.stock, maxCartQuantity) - current) : 0;
      const added = Math.min(quantity, room);
      const reason = !offer ? 'unavailable' : !offer.unitPrice ? 'unpriced' : added === quantity ? 'available'
        : offer.stock < maxCartQuantity ? 'stock' : 'limit';
      const price = offer && saleUnitPrice(offer);
      const unit = price && offer.quantityOffer && current + added >= quantityOfferMinimum ? quantityUnitPrice(price) : price;
      return {sku, requested: quantity, added, unit: unit ?? null, reason};
    });
    // The receipt and all additions commit together. A replay returns its original quantities and price observations.
    const receipt = await tx.cartTransfer.createMany({data: {id: attemptId, customerId, payloadHash, applied: lines}, skipDuplicates: true});
    if (!receipt.count) return {status: 'conflict'};
    for (const [i, line] of lines.entries()) {
      if (line.added) await putLine(tx, customerId, ids[i], (quantities.get(ids[i]) ?? 0) + line.added);
    }
    return {status: 'applied', lines};
  }, {isolationLevel: 'ReadCommitted'});
}
