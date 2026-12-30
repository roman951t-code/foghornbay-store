import 'server-only';
import {z} from 'zod';
import type {PrismaClient, StoreLocale} from '@/generated/prisma/client';
import {cartBatchSize, cartVersion, maxCartQuantity, type CartSnapshot} from '@/lib/cart';
import type {CartPresentationLine} from '@/lib/cart-presentation';
import {quantityOfferMinimum, skuLineAmounts} from '@/lib/pricing/basket';
import {quantityRules} from '@/server/pricing/quantity-offer';
import {currencyForLocale, fitsMinorUnits, money, parseUsdToUah} from '@/lib/pricing/money';
import {publishedProduct, readVariantLabels} from '@/server/catalog/published-product';
import {readExchangeRate} from '@/server/pricing/exchange-rates';

const batchSchema = z.strictObject({
  version: cartVersion,
  lines: z.array(z.strictObject({variantId: z.uuid().toLowerCase(), quantity: z.int().min(1).max(2_147_483_647)}))
    .max(cartBatchSize).refine(lines => new Set(lines.map(line => line.variantId)).size === lines.length, 'Duplicate SKU')
});

export async function getCartPresentationBatch(db: Pick<PrismaClient, '$transaction'>, userId: string | null, locale: StoreLocale,
  input: CartSnapshot): Promise<{lines: CartPresentationLine[]; fxVersion: number | null} | 'cartChanged'> {
  const batch = batchSchema.parse(input);
  if (userId === null && batch.lines.some(line => line.quantity > maxCartQuantity)) throw new RangeError('Invalid guest quantity.');
  const ids = batch.lines.map(line => line.variantId);
  return db.$transaction(async tx => {
    let lines = batch.lines;
    if (userId !== null) {
      const cart = await tx.cart.findFirst({where: {customer: {userId}}, select: {version: true,
        lines: {where: {variantId: {in: ids}}, orderBy: {variantId: 'asc'}, select: {variantId: true, quantity: true}}
      }});
      if (String(cart?.version ?? 0) !== batch.version) return 'cartChanged';
      // The account owns the quantities. A client-provided ID must also be present in its cart.
      lines = cart?.lines ?? [];
      if (lines.length !== ids.length) return 'cartChanged';
    }

    const variants = await tx.productVariant.findMany({where: {id: {in: ids}, product: publishedProduct(locale)},
      select: {id: true, sku: true, stock: true, priceUsdCents: true, markdown: {select: {basisPoints: true}},
        product: {select: {slug: true, translations: {where: {locale}, select: {name: true}},
          media: {take: 1, orderBy: [{sortOrder: 'asc'}, {id: 'asc'}], select: {url: true,
            translations: {where: {locale}, select: {alt: true}}}}}}}
    });
    const participates=await quantityRules(tx,variants.map(v=>v.id));
    const labels = await readVariantLabels(tx, variants.map(variant => variant.id), locale);
    const byId = new Map(variants.map(variant => [variant.id, variant]));
    const currency = currencyForLocale(locale);
    const fx = currency === 'UAH' ? await readExchangeRate(tx) : null;
    const rate = fx && parseUsdToUah(fx.usdToUah);

    return {fxVersion: fx?.version ?? null, lines: lines.map((line): CartPresentationLine => {
      const variant = byId.get(line.variantId);
      if (!variant) return {...line, name: null, slug: null, sku: null, variantLabel: null, image: null, stock: 0, markdownBps: 0,
        unitPrice: null, lineTotal: null, status: 'unavailable'};
      const {stock, sku, product} = variant;
      const name = product.translations[0].name;
      const media = product.media[0];
      const image = media ? {url: media.url, alt: media.translations[0]?.alt ?? name} : null;
      const markdownBps = variant.markdown?.basisPoints ?? 0;
      const quantityOffer = stock >= quantityOfferMinimum && participates(variant.id,product.slug);
      const item = {...line, name, slug: product.slug, sku, variantLabel: labels.get(variant.id) ?? null, image, stock, markdownBps};
      const amounts = currency === 'USD' || rate
        ? skuLineAmounts({baseUnitUsdCents: variant.priceUsdCents, quantity: line.quantity, markdownBps, quantityOffer}, currency, rate)
        : null;
      if (!amounts || !fitsMinorUnits(amounts.gross)) return {...item, unitPrice: null, lineTotal: null, status: 'unpriced'};
      const offer = amounts.quantityUnit !== null ? money(currency, amounts.quantityUnit) : undefined;
      return {...item, unitPrice: money(currency, amounts.unit), lineTotal: money(currency, amounts.net),
        ...(offer && {quantityPrice: offer}),
        status: line.quantity > Math.min(stock, maxCartQuantity) ? 'insufficientStock' : 'available'};
    })};
  }, {isolationLevel: 'RepeatableRead'});
}
