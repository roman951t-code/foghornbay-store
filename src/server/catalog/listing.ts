import 'server-only';
import {Prisma, type StoreLocale} from '@/generated/prisma/client';
import type {AttributeFacet, AttributeOption, CardVariant, CatalogListing, CatalogProduct, CatalogQuery} from '@/lib/catalog-query';
import type {SavedRank} from '@/lib/wishlist-pages';
import {currencyForLocale, type Money} from '@/lib/pricing/money';
import {readExchangeRate} from '@/server/pricing/exchange-rates';
import {quantityOfferMinimum, quantityUnitPrice} from '@/lib/pricing/basket';
import {hasQuantityOffer} from '@/server/pricing/quantity-offer';
import {categoryLinks, categoryPathSql, stockedCategoryIdsSql, type CategorySegment} from './category-path';

type VariantRow = Omit<CardVariant, 'price' | 'regular' | 'quantityPrice'> & {
  priceMinor: string | null; regularMinor: string | null; canBuyMultiple: boolean; quantityOverride: boolean | null;
};
type ListingRow = Omit<CatalogProduct, 'price' | 'variants' | 'categoryHref'> & {
  priceMinor: string | null; variants: VariantRow[]; ancestors: CategorySegment[] | null;
};
type Summary = {
  total: number; page: number; inStockCount: number; min: string | null; max: string | null;
  priceCeilingMinor: string | null; products: ListingRow[]; attributes: AttributeFacet[]; options: AttributeOption[];
};

type ListingScope = {
  wishlistOwner?: string; categoryIds?: string[]; productIds?: string[]; productSlugs?: string[];
  allSpecs?: boolean; sortByCardOffer?: boolean; soldOutLast?: boolean; stockedProductsOnly?: boolean; at?: Date;
};
type RailSnapshot = {fx: Awaited<ReturnType<typeof readExchangeRate>>};

// Call within the transaction that resolved the category subtree or saved product IDs.
export function queryListing(tx: Prisma.TransactionClient, locale: StoreLocale, query: CatalogQuery,
  scope: ListingScope & {rankOnly: true; productIds: string[]}): Promise<SavedRank[]>;
export function queryListing(tx: Prisma.TransactionClient, locale: StoreLocale, query: CatalogQuery,
  scope: ListingScope & {rail: RailSnapshot}): Promise<CatalogProduct[]>;
export function queryListing(tx: Prisma.TransactionClient, locale: StoreLocale, query: CatalogQuery,
  scope?: ListingScope): Promise<CatalogListing>;
export async function queryListing(tx: Prisma.TransactionClient, locale: StoreLocale, query: CatalogQuery,
  {categoryIds, productIds, productSlugs, wishlistOwner, allSpecs, sortByCardOffer, soldOutLast, stockedProductsOnly, at, rankOnly, rail}:
    ListingScope & {rankOnly?: true; rail?: RailSnapshot} = {}): Promise<CatalogListing | SavedRank[] | CatalogProduct[]> {
  const currency = currencyForLocale(locale);
  const fx = rail ? rail.fx : currency === 'UAH' ? await readExchangeRate(tx) : null;
  const rate = currency === 'USD' ? '1' : fx?.usdToUah ?? null;
  const priced = (minor: string | null): Money | null => minor === null ? null : {currency, minor};
  const conditions = [Prisma.sql`p.status = 'PUBLISHED'`];
  if (!query.valid) conditions.push(Prisma.sql`FALSE`);
  if (query.newArrivals) conditions.push(Prisma.sql`p.id IN (SELECT id FROM newest)`);
  if (categoryIds) conditions.push(Prisma.sql`p."primaryCategoryId" = ANY(${categoryIds}::uuid[])`);
  if (productIds) conditions.push(Prisma.sql`p.id = ANY(${productIds}::uuid[])`);
  if (productSlugs) conditions.push(Prisma.sql`p.slug = ANY(${productSlugs}::text[])`);
  if (wishlistOwner !== undefined) conditions.push(Prisma.sql`EXISTS (
    SELECT 1 FROM "WishlistItem" wi JOIN "Customer" customer ON customer.id = wi."customerId"
    WHERE wi."productId" = p.id AND customer."userId" = ${wishlistOwner})`);
  if (query.search) conditions.push(Prisma.sql`strpos(lower(t.name || ' ' || t.description), lower(${query.search})) > 0`);
  if (query.collection || query.promotional) {
    const now = at ? Prisma.sql`${at}::timestamptz` : Prisma.sql`CURRENT_TIMESTAMP`;
    // One product can belong to several promoted collections. Count it once in every facet.
    const promotion = query.promotional ? Prisma.sql`AND EXISTS (
      SELECT 1 FROM "Promotion" promo
      JOIN "PromotionTranslation" pt ON pt."promotionSlug" = promo.slug AND pt.locale = t.locale
      WHERE promo."collectionSlug" = c.slug AND pt."publishedAt" <= ${now}
        AND (promo."startsAt" IS NULL OR promo."startsAt" <= ${now})
        AND (promo."endsAt" IS NULL OR promo."endsAt" > ${now})
    )` : Prisma.empty;
    conditions.push(Prisma.sql`EXISTS (
      SELECT 1 FROM "CollectionProduct" member
      JOIN "Collection" c ON c.slug = member."collectionSlug"
      JOIN "CollectionTranslation" ct ON ct."collectionSlug" = c.slug AND ct.locale = t.locale
      WHERE member."productId" = p.id AND ct."publishedAt" <= ${now}
        AND (c."startsAt" IS NULL OR c."startsAt" <= ${now})
        AND (c."endsAt" IS NULL OR c."endsAt" > ${now})
        ${query.collection ? Prisma.sql`AND c.slug = ${query.collection}` : Prisma.empty}
        ${promotion}
    )`);
  }
  const skuConditions = [Prisma.sql`TRUE`];
  for (const attribute of query.attributes) {
    skuConditions.push(Prisma.sql`EXISTS (
      SELECT 1 FROM localized_attributes a WHERE a."productId" = p.id
        AND a.attribute = ${attribute.code} AND a.value IN (${Prisma.join(attribute.values)})
    )`);
  }
  if (query.inStock) skuConditions.push(Prisma.sql`v.stock > 0`);
  if (query.outOfStock) skuConditions.push(Prisma.sql`NOT EXISTS (SELECT 1 FROM "ProductVariant" available WHERE available."productId" = p.id AND available.stock > 0)`);
  const priceConditions = [Prisma.sql`TRUE`];
  if (query.min !== null) priceConditions.push(Prisma.sql`price >= ${query.min}`);
  if (query.max !== null) priceConditions.push(Prisma.sql`price <= ${query.max}`);
  const sort = query.sort === 'price-asc' ? Prisma.sql`price ASC NULLS LAST` :
    query.sort === 'price-desc' ? Prisma.sql`price DESC NULLS LAST` : Prisma.sql`"createdAt" DESC`;
  // Page selection and JSON aggregation must agree, including at the stock boundary.
  const order = soldOutLast ? Prisma.sql`"inStock" DESC, ${sort}, id` : Prisma.sql`${sort}, id`;
  const lowestPrice = sortByCardOffer
    ? Prisma.sql`CASE WHEN bool_or(stock > 0) THEN min(price) FILTER (WHERE stock > 0) ELSE min(price) END`
    : Prisma.sql`min(price)`;
  // Check availability per model before pagination and keep every option in the card's SKU picker.
  const stockFilter = stockedProductsOnly ? Prisma.sql`HAVING bool_or(stock > 0)` : Prisma.empty;
  // Select the same eight models for the badges and the grid before applying listing filters.
  const matching = Prisma.sql`
    WITH newest AS (
      SELECT p.id FROM "Product" p
      JOIN "ProductTranslation" t ON t."productId" = p.id AND t.locale = ${locale}::"StoreLocale"
      WHERE p.status = 'PUBLISHED' AND EXISTS (SELECT 1 FROM "ProductVariant" v WHERE v."productId" = p.id)
      ORDER BY p."createdAt" DESC, p.id LIMIT 8
    ), localized_attributes AS (
      SELECT pa."productId", d.code AS attribute, dt.name, v.code AS value, vt.label
      FROM "ProductAttribute" pa JOIN "AttributeValue" v ON v.id = pa."valueId"
      JOIN "AttributeDefinition" d ON d.id = v."attributeId"
      JOIN "AttributeDefinitionTranslation" dt ON dt."attributeId" = d.id AND dt.locale = ${locale}::"StoreLocale"
      JOIN "AttributeValueTranslation" vt ON vt."valueId" = v.id AND vt.locale = dt.locale
    ), scoped_products AS (
      SELECT p.id, p.slug, p."createdAt", t.name
      FROM "Product" p JOIN "ProductTranslation" t ON t."productId" = p.id AND t.locale = ${locale}::"StoreLocale"
      WHERE ${Prisma.join(conditions, ' AND ')} AND EXISTS (SELECT 1 FROM "ProductVariant" v WHERE v."productId" = p.id)
    ), scoped_skus AS (
      SELECT p.*, v.id AS variant, v.sku, v.options, v.stock, coalesce(m."basisPoints", 0) AS markdown,
        net.price, CASE WHEN net.price < unit.amount THEN unit.amount END AS regular
      FROM scoped_products p
      JOIN "ProductVariant" v ON v."productId" = p.id
      LEFT JOIN "VariantMarkdown" m ON m."variantId" = v.id
      CROSS JOIN LATERAL (SELECT round(v."priceUsdCents" * ${rate}::numeric) AS amount) unit
      CROSS JOIN LATERAL (SELECT CASE WHEN unit.amount <= 9223372036854775807
        THEN unit.amount - round(unit.amount * coalesce(m."basisPoints", 0) * 0.0001) END AS price) net
      WHERE ${Prisma.join(skuConditions, ' AND ')}
    ), matched_skus AS (
      SELECT * FROM scoped_skus WHERE ${Prisma.join(priceConditions, ' AND ')}
    ), matched AS (
      SELECT id, slug, "createdAt", name, ${lowestPrice} AS price, max(price) AS highest, bool_or(stock > 0) AS "inStock"
      FROM matched_skus GROUP BY id, slug, "createdAt", name
      ${stockFilter}
    )`;
  if (rankOnly) {
    return tx.$queryRaw<SavedRank[]>`${matching}
      SELECT id, slug, (extract(epoch FROM "createdAt") * 1000000)::bigint::text AS created, price::text
      FROM matched`;
  }
  // Resolve paths only for sold-out cards on this page, inside the listing snapshot.
  const categoryId = Prisma.sql`(SELECT p."primaryCategoryId" FROM "Product" p WHERE p.id = page_rows.id)`;
  const stockedIds = Prisma.sql`SELECT id FROM stocked_categories`;
  const [result] = await tx.$queryRaw<Summary[]>`${matching}, summary AS (
      SELECT count(*)::int AS total, count(*) FILTER (WHERE "inStock")::int AS "inStockCount",
        min(price)::text AS min, max(highest)::text AS max FROM matched
    ), bounds AS (
      SELECT *, least(${query.page}::int, greatest(1, ceil(total::numeric / ${query.perPage})::int)) AS page FROM summary
    ), page_rows AS (
      SELECT id, slug, name, price, "createdAt", "inStock" FROM matched
      ORDER BY ${order} LIMIT ${query.perPage} OFFSET (SELECT (page::bigint - 1) * ${query.perPage} FROM bounds)
    ), page_skus AS (
      -- Read overrides only for this page. Older schemas without the column yield null.
      SELECT s.*, (to_jsonb(v)->>'quantityOffer')::boolean AS quantity_override
      FROM matched_skus s JOIN page_rows p ON p.id = s.id
      JOIN "ProductVariant" v ON v.id = s.variant
    ), option_labels AS (
      SELECT s.variant, string_agg(vt.label, ' · ' ORDER BY opt.key) AS label
      FROM page_skus s CROSS JOIN LATERAL jsonb_each_text(s.options) opt
      JOIN "AttributeDefinition" d ON d.code = opt.key
      JOIN "AttributeValue" v ON v."attributeId" = d.id AND v.code = opt.value
      JOIN "AttributeValueTranslation" vt ON vt."valueId" = v.id AND vt.locale = ${locale}::"StoreLocale"
      GROUP BY s.variant
    ), card_variants AS (
      SELECT s.id, jsonb_agg(jsonb_build_object('id', s.variant, 'sku', s.sku, 'available', s.stock > 0,
        'priceMinor', s.price::text, 'regularMinor', s.regular::text, 'label', opt.label,
        'quantityOverride', s.quantity_override, 'canBuyMultiple', s.stock >= ${quantityOfferMinimum} AND s.markdown = 0)
        ORDER BY s.price NULLS LAST, s.sku) AS variants
      FROM page_skus s LEFT JOIN option_labels opt ON opt.variant = s.variant GROUP BY s.id
    ), card_specs AS MATERIALIZED (
      SELECT a."productId", a.attribute, a.name, string_agg(a.label, ', ' ORDER BY a.label, a.value) AS label,
        row_number() OVER (PARTITION BY a."productId" ORDER BY a.attribute) AS position
      FROM localized_attributes a JOIN page_rows p ON p.id = a."productId"
      WHERE btrim(a.name) <> '' AND btrim(a.label) <> ''
      GROUP BY a."productId", a.attribute, a.name
    ), stocked_categories AS MATERIALIZED (
      ${stockedCategoryIdsSql(locale)}
    ), cards AS (
      SELECT page_rows.*, card_variants.variants,
        page_rows.id IN (SELECT id FROM newest) AS "isNew",
        CASE WHEN NOT page_rows."inStock" THEN (
          SELECT jsonb_agg(segment) FROM (${categoryPathSql(locale, categoryId, {stockedIds})}) segment
        ) END AS ancestors,
        coalesce((SELECT jsonb_agg(jsonb_build_object('url', m.url, 'alt', coalesce(mt.alt, page_rows.name))
          ORDER BY m."sortOrder", m.id) FROM "ProductMedia" m
          LEFT JOIN "ProductMediaTranslation" mt ON mt."mediaId" = m.id AND mt.locale = ${locale}::"StoreLocale"
          WHERE m."productId" = page_rows.id), '[]') AS images,
        coalesce((SELECT jsonb_agg(jsonb_build_object('code', a.attribute, 'name', a.name, 'label', a.label)
          ORDER BY a.position) FROM card_specs a WHERE a."productId" = page_rows.id ${allSpecs ? Prisma.empty : Prisma.sql`AND a.position <= 5`}), '[]') AS specs,
        reviews.count, reviews.rating
      FROM page_rows JOIN card_variants ON card_variants.id = page_rows.id
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS count, avg("ratingHalfSteps") / 2 AS rating FROM "Review"
        WHERE "productId" = page_rows.id AND status = 'PUBLISHED'
      ) reviews
    ), filter_options AS (
      SELECT DISTINCT a.attribute, a.name, a.value, a.label FROM scoped_products p
      JOIN localized_attributes a ON a."productId" = p.id
    ), facet_counts AS (
      SELECT a.attribute, a.name, a.value, a.label, count(*)::int AS count
      FROM matched JOIN localized_attributes a ON a."productId" = matched.id
      GROUP BY a.attribute, a.name, a.value, a.label
    )
    SELECT ${rail ? Prisma.empty : Prisma.sql`bounds.*, (SELECT max(price)::text FROM scoped_skus) AS "priceCeilingMinor",
      coalesce((SELECT jsonb_agg(to_jsonb(o) ORDER BY name, label, attribute, value) FROM filter_options o), '[]') AS options,
      coalesce((SELECT jsonb_agg(to_jsonb(f) ORDER BY attribute, value) FROM facet_counts f), '[]') AS attributes,`}
      coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'slug', slug, 'name', name,
        'priceMinor', price::text, 'inStock', "inStock", 'variants', variants, 'images', images, 'specs', specs,
        'reviewCount', count, 'rating', rating, 'ancestors', ancestors, 'isNew', "isNew") ORDER BY ${order}) FROM cards), '[]') AS products
    FROM bounds
  `;
  const products = result.products.map(({priceMinor, variants, ancestors, isNew, ...product}) => ({...product, price: priced(priceMinor),
      ...(isNew && {isNew}),
      ...(ancestors && {categoryHref: categoryLinks(ancestors).similarCategoryHref}),
      variants: variants.map(({priceMinor, regularMinor, canBuyMultiple, quantityOverride, ...sku}) => {
        const price = priced(priceMinor);
        return {...sku, price, regular: priced(regularMinor),
          ...(price && canBuyMultiple && (quantityOverride ?? hasQuantityOffer(product.slug)) && {quantityPrice: quantityUnitPrice(price)})};
      })
    }));
  if (rail) return products;
  return {
    total: result.total, page: result.page, perPage: query.perPage, pages: Math.ceil(result.total / query.perPage),
    currency, fxVersion: fx?.version ?? null, valid: query.valid, priceCeilingMinor: result.priceCeilingMinor, attributeOptions: result.options,
    products,
    facets: {inStock: result.inStockCount, min: priced(result.min), max: priced(result.max), attributes: result.attributes}
  };
}
