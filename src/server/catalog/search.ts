import 'server-only';
import type {PrismaClient, StoreLocale} from '@/generated/prisma/client';
import {minSuggestionLength, normalizeSearch, type SearchOption, type SearchSuggestions} from '@/lib/catalog-query';

type Match = {
  name: string;
  slug: string;
  image: string | null;
  category: string | null;
  parent: string | null;
  path: string[] | null;
};

export async function getSearchSuggestions(db: Pick<PrismaClient, '$queryRaw'>, locale: StoreLocale, input: string): Promise<SearchSuggestions> {
  const query = normalizeSearch(input);
  if (query.length < minSuggestionLength) return {products: [], categories: []};

  // A missing ancestor translation hides the category link, but the product can still be reached by slug.
  const matches = await db.$queryRaw<Match[]>`
    WITH RECURSIVE localized AS (
      SELECT c.id, c."parentId", t.name, CASE WHEN t.locale = 'uk' THEN c."slugUk" ELSE c."slugEn" END AS slug
      FROM "Category" c JOIN "CategoryTranslation" t ON t."categoryId" = c.id
      WHERE t.locale = ${locale}::"StoreLocale"
    ), tree AS (
      SELECT id, name, NULL::text AS parent, ARRAY[slug] AS path FROM localized WHERE "parentId" IS NULL
      UNION ALL
      SELECT c.id, c.name, tree.name, array_append(tree.path, c.slug) FROM localized c JOIN tree ON c."parentId" = tree.id
    )
    SELECT t.name, p.slug, tree.name AS category, tree.parent, tree.path,
      (SELECT m.url FROM "ProductMedia" m WHERE m."productId" = p.id ORDER BY m."sortOrder", m.id LIMIT 1) AS image
    FROM "ProductTranslation" t JOIN "Product" p ON p.id = t."productId"
    LEFT JOIN tree ON tree.id = p."primaryCategoryId"
    WHERE t.locale = ${locale}::"StoreLocale" AND p.status = 'PUBLISHED'
      AND EXISTS (SELECT 1 FROM "ProductVariant" v WHERE v."productId" = p.id)
      AND strpos(lower(t.name || ' ' || t.description), lower(${query})) > 0
    ORDER BY (strpos(lower(t.name), lower(${query})) = 1) DESC, lower(t.name), p.id LIMIT 6`;

  const categories = new Map<string, SearchOption>();
  const products = matches.map(({slug, name, image, category, parent, path}) => {
    const product = {name, href: '/p/' + encodeURIComponent(slug), image};
    if (!category || !path) return {...product, category: null};
    const href = '/c/' + path.map(encodeURIComponent).join('/');
    categories.set(href, {name: category, href});
    return {...product, category: {name: parent ? parent + ' / ' + category : category, href}};
  });
  return {products, categories: [...categories.values()]};
}
