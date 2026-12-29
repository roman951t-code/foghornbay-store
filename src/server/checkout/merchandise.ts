import 'server-only';
import type {Prisma, StoreLocale} from '@/generated/prisma/client';
import {maxCartQuantity} from '@/lib/cart';
import {quantityRules} from '@/server/pricing/quantity-offer';

export async function readCheckoutMerchandise(tx: Prisma.TransactionClient, customerId: string, locale: StoreLocale, includePhoto = false) {
  const lines = await tx.cartLine.findMany({where: {customerId}, orderBy: {variantId: 'asc'},
    select: {id: true, version: true, quantity: true, variant: {select: {
      id: true, productId: true, priceUsdCents: true, options: true, sku: true, stock: true,
      markdown: {select: {basisPoints: true}},
      product: {select: {status: true, slug: true, media: includePhoto && {take: 1, orderBy: [{sortOrder: 'asc'}, {id: 'asc'}], select: {url: true}},
        translations: {where: {locale}, select: {name: true}}}}
    }}}
  });
  const participates=await quantityRules(tx,lines.map(line=>line.variant.id));
  return lines.map(({id, version, quantity, variant}) => {
    const translation = variant.product.translations[0];
    if (!translation || variant.product.status !== 'PUBLISHED') throw new Error('SKU_UNAVAILABLE');
    if (quantity > Math.min(maxCartQuantity, variant.stock)) throw new Error('INSUFFICIENT_STOCK');
    const pricing = {variantId: variant.id, quantity, baseUnitUsdCents: variant.priceUsdCents,
      markdownBps: variant.markdown?.basisPoints ?? 0, quantityOffer: participates(variant.id,variant.product.slug)};
    return {slug: variant.product.slug, image: variant.product.media?.[0]?.url ?? null, pricing, snapshot: {
      cartLineId: id, cartLineVersion: version, variantId: variant.id, productId: variant.productId,
      productName: translation.name, sku: variant.sku, options: variant.options as Prisma.JsonObject,
      quantity, baseUnitUsdCents: variant.priceUsdCents}};
  });
}
