import 'server-only';
import type {Prisma, PrismaClient, StoreLocale} from '@/generated/prisma/client';
import type {CatalogBranch, CatalogQuery, DirectoryLink} from '@/lib/catalog-query';
import {queryListing} from './listing';
import {listPublicCollections} from '@/server/content/public-content';
import {publishedProduct} from './published-product';

export type CategoryNode = {
  id: string;
  name: string;
  description: string | null;
  slug: string;
  alternateSlug: string | null;
  children: CategoryNode[];
};

export async function getCategoryTree(db: Pick<Prisma.TransactionClient, 'categoryTranslation'>, locale: StoreLocale) {
  const alternate = locale === 'uk' ? 'en' : 'uk';
  const rows = await db.categoryTranslation.findMany({
    where: {locale},
    orderBy: [{category: {sortOrder: 'asc'}}, {categoryId: 'asc'}],
    select: {categoryId: true, name: true, description: true, category: {
      select: {parentId: true, slugUk: true, slugEn: true, translations: {where: {locale: alternate}, select: {locale: true}}}
    }}
  });
  const nodes = new Map<string, CategoryNode>();
  for (const {categoryId, name, description, category} of rows) {
    const slug = locale === 'uk' ? category.slugUk : category.slugEn;
    const otherSlug = locale === 'uk' ? category.slugEn : category.slugUk;
    nodes.set(categoryId, {id: categoryId, name, description, slug,
      alternateSlug: category.translations.length ? otherSlug : null, children: []});
  }
  const roots: CategoryNode[] = [];
  for (const {categoryId, category: {parentId}} of rows) {
    const node = nodes.get(categoryId)!;
    if (parentId === null) roots.push(node);
    else nodes.get(parentId)?.children.push(node);
  }
  return roots;
}

// Each segment selects one child of the preceding category. Only translated roots are reachable.
export function resolveCategoryPath(roots: readonly CategoryNode[], segments: readonly string[]) {
  const path: CategoryNode[] = [];
  let siblings = roots;
  for (const segment of segments) {
    const node = siblings.find(candidate => candidate.slug === segment);
    if (!node) return null;
    path.push(node);
    siblings = node.children;
  }
  return path.length ? path : null;
}

export function categorySubtreeIds(root: CategoryNode) {
  const pending = [root];
  for (let index = 0; index < pending.length; index++) {
    for (const child of pending[index].children) pending.push(child);
  }
  return pending.map(node => node.id);
}

function categoryHref(segments: readonly string[]) {
  return '/c/' + segments.map(encodeURIComponent).join('/');
}

type CategoryPreview = Pick<CatalogBranch, 'image' | 'productCount' | 'products'>;

async function categoryPreviews(tx: Prisma.TransactionClient, locale: StoreLocale, roots: CategoryNode[]) {
  const previews = new Map<string, CategoryPreview>();
  if (!roots.length) return previews;
  // Collect counts, localized examples and the first available photo in one round trip.
  // A product without media can still be an example. The photo may come from a later product.
  const rows = await tx.$queryRaw<(CategoryPreview & {id: string})[]>`
    WITH localized AS (
      SELECT p.id, p."primaryCategoryId" AS category, p.slug, t.name,
        row_number() OVER (PARTITION BY p."primaryCategoryId" ORDER BY p.slug) AS position
      FROM "Product" p JOIN "ProductTranslation" t ON t."productId" = p.id
      WHERE p.status = 'PUBLISHED' AND t.locale = ${locale}::"StoreLocale"
        AND p."primaryCategoryId" = ANY(${roots.flatMap(categorySubtreeIds)}::uuid[])
    ), photos AS (
      SELECT DISTINCT ON (p.category) p.category, m.url
      FROM localized p JOIN "ProductMedia" m ON m."productId" = p.id
      ORDER BY p.category, p.slug, m."sortOrder", m.id
    )
    SELECT p.category AS id, count(*)::int AS "productCount", photos.url AS image,
      jsonb_agg(jsonb_build_object('name', p.name, 'href', '/p/' || p.slug) ORDER BY p.position)
        FILTER (WHERE p.position <= 3) AS products
    FROM localized p LEFT JOIN photos ON photos.category = p.category
    GROUP BY p.category, photos.url`;
  const direct = new Map(rows.map(row => [row.id, row]));
  function summarize(node: CategoryNode): CategoryPreview {
    const row = direct.get(node.id);
    const children = node.children.map(summarize);
    const preview = {
      productCount: children.reduce((sum, child) => sum + child.productCount, row?.productCount ?? 0),
      image: row?.image ?? children.find(child => child.image)?.image ?? null,
      products: [...(row?.products ?? []), ...children.flatMap(child => child.products)].slice(0, 3)
    };
    previews.set(node.id, preview);
    return preview;
  }
  roots.forEach(summarize);
  return previews;
}

async function navigationTree(tx: Prisma.TransactionClient, locale: StoreLocale) {
  const tree = await getCategoryTree(tx, locale);
  const previews = await categoryPreviews(tx, locale, tree);
  function branch(node: CategoryNode, parent: string): CatalogBranch {
    const href = parent + '/' + encodeURIComponent(node.slug);
    const children = node.children.map(child => branch(child, href));
    return {name: node.name, href, ...previews.get(node.id)!, children};
  }
  return tree.map(root => branch(root, '/c'));
}

export function getCatalogNavigation(db: Pick<PrismaClient, '$transaction'>, locale: StoreLocale) {
  return db.$transaction(tx => navigationTree(tx, locale), {isolationLevel: 'RepeatableRead'});
}

function directoryLinks(nodes: CategoryNode[], segments: string[] = []): DirectoryLink[] {
  return nodes.map(node => {
    const path = [...segments, node.slug];
    return {name: node.name, href: categoryHref(path), children: directoryLinks(node.children, path)};
  });
}

export async function getCatalogListing(db: Pick<PrismaClient, '$transaction'>, locale: StoreLocale, query: CatalogQuery) {
  return db.$transaction(async tx => ({
    categories: directoryLinks(await getCategoryTree(tx, locale)),
    collections: await listPublicCollections(tx, locale),
    listing: await queryListing(tx, locale, query, {soldOutLast: true})
  }), {isolationLevel: 'RepeatableRead'});
}

export async function getCatalogDirectory(db: Pick<PrismaClient, '$transaction'>, locale: StoreLocale) {
  return db.$transaction(async tx => {
    const categories = await navigationTree(tx, locale);
    const products = await tx.product.findMany({
      where: publishedProduct(locale), orderBy: {slug: 'asc'}, take: 3,
      select: {media: {orderBy: [{sortOrder: 'asc'}, {id: 'asc'}], take: 1, select: {url: true}}}
    });
    const defaultImage = products.find(product => product.media[0]?.url)?.media[0].url ?? null;
    return {categories, defaultImage, hasProducts: products.length > 0, readAt: Date.now()};
  }, {isolationLevel: 'RepeatableRead'});
}

export async function getPublicCategory(db: Pick<PrismaClient, '$transaction'>, locale: StoreLocale, segments: readonly string[], query?: CatalogQuery) {
  return db.$transaction(async tx => {
    const path = resolveCategoryPath(await getCategoryTree(tx, locale), segments);
    if (!path) return null;
    const category = path[path.length - 1];
    const ids = categorySubtreeIds(category);
    const productCount = await tx.product.count({where: publishedProduct(locale, ids)});
    const href = categoryHref(segments);
    const previews = query ? await categoryPreviews(tx, locale, category.children) : null;
    const otherSegments = path.flatMap(node => node.alternateSlug === null ? [] : [node.alternateSlug]);
    return {
      id: category.id, name: category.name, description: category.description, productCount, href,
      collections: query ? await listPublicCollections(tx, locale) : [],
      listing: query ? await queryListing(tx, locale, query, {categoryIds: ids, soldOutLast: true}) : null,
      alternateHref: otherSegments.length === path.length ? categoryHref(otherSegments) : null,
      ancestors: path.slice(0, -1).map((node, index) => ({id: node.id, name: node.name, href: categoryHref(segments.slice(0, index + 1))})),
      children: category.children.map(node => ({id: node.id, name: node.name, href: href + '/' + encodeURIComponent(node.slug),
        image: previews?.get(node.id)?.image ?? null}))
    };
  }, {isolationLevel: 'RepeatableRead'});
}
