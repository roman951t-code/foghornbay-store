import 'server-only';
import type {Prisma, PrismaClient, StoreLocale} from '@/generated/prisma/client';
import {quantityOfferMinimum, skuLineAmounts} from '@/lib/pricing/basket';
import {quantityRules} from '@/server/pricing/quantity-offer';
import {parseCatalogQuery} from '@/lib/catalog-query';
import {currencyForLocale, fitsMinorUnits, money, parseUsdToUah} from '@/lib/pricing/money';
import {readExchangeRate} from '@/server/pricing/exchange-rates';
import {categoryLinks, categoryPathSql, type CategorySegment} from './category-path';
import {queryListing} from './listing';

export function publishedProduct(locale: StoreLocale, categoryIds?: readonly string[]) {
  return {
    status: 'PUBLISHED',
    translations: {some: {locale}},
    ...(categoryIds === undefined ? {} : {primaryCategoryId: {in: [...categoryIds]}})
  } satisfies Prisma.ProductWhereInput;
}

export async function readVariantLabels(tx: Prisma.TransactionClient, ids: string[], locale: StoreLocale) {
  const optionLabels = await tx.$queryRaw<{variantId: string; label: string}[]>`
    SELECT v.id AS "variantId", string_agg(vt.label, ' · ' ORDER BY opt.key) AS label
    FROM "ProductVariant" v CROSS JOIN LATERAL jsonb_each_text(v.options) opt
    JOIN "AttributeDefinition" d ON d.code = opt.key
    JOIN "AttributeValue" av ON av."attributeId" = d.id AND av.code = opt.value
    JOIN "AttributeValueTranslation" vt ON vt."valueId" = av.id AND vt.locale = ${locale}::"StoreLocale"
    WHERE v.id = ANY(${ids}::uuid[]) GROUP BY v.id`;
  return new Map(optionLabels.map(row => [row.variantId, row.label]));
}

export async function getPublicProductBySlug(db: Pick<PrismaClient, '$transaction'>, locale: StoreLocale, slug: string) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return null;
  return db.$transaction(async tx => {
    const alternate = locale === 'uk' ? 'en' : 'uk';
    const product = await tx.product.findUnique({
      where: {slug, ...publishedProduct(locale)},
      select: {
        id: true, slug: true, defaultVariantId: true, primaryCategoryId: true,
        variants: {orderBy: {sku: 'asc'}, select: {id: true, sku: true, stock: true, options: true,
          priceUsdCents: true, markdown: {select: {basisPoints: true}}}},
        media: {orderBy: [{sortOrder: 'asc'}, {id: 'asc'}], select: {id: true, url: true,
          translations: {where: {locale}, select: {alt: true}}}},
        attributes: {select: {value: {select: {translations: {where: {locale}, select: {label: true}},
          attribute: {select: {code: true, translations: {where: {locale}, select: {name: true}}}}}}}},
        translations: {where: {locale}, select: {name: true, description: true}},
        _count: {select: {translations: {where: {locale: alternate}}}}
      }
    });
    if (!product) return null;
    const currency = currencyForLocale(locale);
    const fx = currency === 'UAH' ? await readExchangeRate(tx) : null;
    const rate = fx ? parseUsdToUah(fx.usdToUah) : null;
    const labels = await readVariantLabels(tx, product.variants.map(variant => variant.id), locale);
    // Name a single shared option (e.g. Finish). Composite or incomplete choices keep the generic legend.
    const axes = product.variants.map(variant => Object.keys(variant.options ?? {}));
    const axis = axes[0]?.[0];
    const commonAxis = axis && axes.length > 1 && axes.every(keys => keys.length === 1 && keys[0] === axis);
    const dimension = commonAxis && product.variants.every(v => labels.has(v.id))
      ? await tx.attributeDefinitionTranslation.findFirst({where: {locale, attribute: {code: axis}}, select: {name: true}})
      : null;
    const participates=await quantityRules(tx,product.variants.map(v=>v.id));
    const variants = product.variants.map(variant => {
      const line = {id: variant.id, sku: variant.sku, stock: variant.stock, label: labels.get(variant.id) ?? null};
      if (currency === 'UAH' && !rate) return {...line, price: null, regular: null, quantityPrice: undefined};
      const {unit, net, quantityUnit} = skuLineAmounts({baseUnitUsdCents: variant.priceUsdCents, quantity: 1,
        markdownBps: variant.markdown?.basisPoints, quantityOffer:participates(variant.id,product.slug)}, currency, rate);
      if (!fitsMinorUnits(unit)) return {...line, price: null, regular: null, quantityPrice: undefined};
      return {...line, price: money(currency, net), regular: unit !== net ? money(currency, unit) : null,
        quantityPrice: variant.stock >= quantityOfferMinimum && quantityUnit !== null ? money(currency, quantityUnit) : undefined};
    });
    const price = variants.find(variant => variant.id === product.defaultVariantId)?.price ?? null;
    const knownInStock = variants.some(variant => variant.stock > 0);
    const ancestors = await tx.$queryRaw<CategorySegment[]>(categoryPathSql(locale, product.primaryCategoryId, {knownInStock}));
    const copy = product.translations[0];
    const specs = product.attributes.flatMap(({value}) => {
      const name = value.attribute.translations[0]?.name;
      const label = value.translations[0]?.label;
      return name && label ? [{code: value.attribute.code, name, label}] : [];
    }).sort((a, b) => a.code.localeCompare(b.code) || a.label.localeCompare(b.label, locale));
    // Fetch one extra card in case the current product is on the first page.
    const related = await queryListing(tx, locale, parseCatalogQuery({perPage: '7'}), {
      categoryIds: [product.primaryCategoryId], stockedProductsOnly: true
    });
    return {
      related: related.products.filter(item => item.id !== product.id).slice(0, 6),
      id: product.id, slug: product.slug, ...copy, variants, variantDimension: dimension?.name ?? null, defaultVariantId: product.defaultVariantId, specs,
      ...categoryLinks(ancestors),
      images: product.media.map(media => ({id: media.id, url: media.url, alt: media.translations[0]?.alt ?? copy.name})),
      price, rateRecordedAt: price && fx ? fx.recordedAt : null, variantRateRecordedAt: fx?.recordedAt ?? null,
      alternateHref: product._count.translations ? '/p/' + product.slug : null
    };
  }, {isolationLevel: 'RepeatableRead'});
}
