import 'server-only';
import {Prisma, type StoreLocale} from '@/generated/prisma/client';

export type CategorySegment = {name: string | null; slug: string; hasStock: boolean};

// Propagate stock through translated edges only, exactly as a localized category listing would.
export function stockedCategoryIdsSql(locale: StoreLocale) {
  return Prisma.sql`
    WITH RECURSIVE stocked AS (
      SELECT ct."categoryId" AS id FROM "CategoryTranslation" ct
      WHERE ct.locale = ${locale}::"StoreLocale" AND EXISTS (
        SELECT 1 FROM "Product" p
        JOIN "ProductTranslation" pt ON pt."productId" = p.id AND pt.locale = ct.locale
        JOIN "ProductVariant" v ON v."productId" = p.id
        WHERE p."primaryCategoryId" = ct."categoryId" AND p.status = 'PUBLISHED' AND v.stock > 0
      )
      UNION
      SELECT c."parentId" FROM stocked s JOIN "Category" c ON c.id = s.id
      JOIN "CategoryTranslation" ct ON ct."categoryId" = c."parentId" AND ct.locale = ${locale}::"StoreLocale"
    )
    SELECT id FROM stocked`;
}

// Accept a bound ID for a detail page or a correlated SQL expression for listing cards.
export function categoryPathSql(locale: StoreLocale, categoryId: string | Prisma.Sql,
  {knownInStock = false, stockedIds = stockedCategoryIdsSql(locale)}: {knownInStock?: boolean; stockedIds?: Prisma.Sql} = {}) {
  return Prisma.sql`
    WITH RECURSIVE path AS (
      SELECT id, "parentId", "slugUk", "slugEn", 0 AS depth FROM "Category" WHERE id = ${categoryId}::uuid
      UNION ALL
      SELECT c.id, c."parentId", c."slugUk", c."slugEn", path.depth + 1 FROM "Category" c JOIN path ON c.id = path."parentId"
    )
    SELECT t.name, CASE WHEN ${locale}::text = 'uk' THEN path."slugUk" ELSE path."slugEn" END AS slug,
      CASE WHEN ${knownInStock} AND bool_and(t.name IS NOT NULL) OVER () THEN true
        ELSE path.id IN (${stockedIds}) END AS "hasStock"
    FROM path LEFT JOIN "CategoryTranslation" t ON t."categoryId" = path.id AND t.locale = ${locale}::"StoreLocale"
    ORDER BY path.depth DESC`;
}

export function categoryLinks(ancestors: CategorySegment[]) {
  const breadcrumbs: {name: string; href: string}[] = [];
  let href = '/c';
  let similarCategoryHref: string | undefined;
  for (const ancestor of ancestors) {
    if (ancestor.name === null) break;
    href += '/' + encodeURIComponent(ancestor.slug);
    breadcrumbs.push({name: ancestor.name, href});
    if (ancestor.hasStock) similarCategoryHref = href;
  }
  return {breadcrumbs, similarCategoryHref};
}
