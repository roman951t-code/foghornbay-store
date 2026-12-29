import 'server-only';
import type {PrismaClient, StoreLocale} from '@/generated/prisma/client';
import {cardOffer, parseCatalogQuery} from '@/lib/catalog-query';
import type {ComparisonItem} from '@/lib/comparison';
import {packedIndex} from './intent/packed';
import type {Index} from './intent/ranking';
import {queryListing} from './listing';

const capacity = 128;
type Model = Pick<ComparisonItem, 'slug' | 'specs'> & {id: string; categoryId: string; parentId: string | null};

// Rank by cosine similarity of normalized BGE-M3 embeddings. Prefer the same
// product type and require stronger evidence for cross-category suggestions.
function nearestModels(source: Model, products: Model[], index: Index) {
  const vector = index.get(source.id)?.vector;
  if (!vector) return null;
  const codes = source.specs.map(spec => spec.code);
  return products.flatMap(item => {
    const other = index.get(item.id)?.vector;
    if (item.id === source.id || !other) return [];
    const sameType = source.categoryId === item.categoryId;
    // Related categories such as headphones and earbuds share a spec layout.
    // A shared word like "desk" alone should never pair a lamp with a clock.
    if (!sameType && (!source.parentId || source.parentId !== item.parentId || codes.length < 2 ||
      codes.length !== item.specs.length || item.specs.some(spec => !codes.includes(spec.code)))) return [];
    const score = vector.reduce((sum, value, i) => sum + value * other[i], 0);
    return score >= (sameType ? 0.55 : 0.6) ? [{slug: item.slug, sameType, score}] : [];
  }).sort((a, b) => Number(b.sameType) - Number(a.sameType) || b.score - a.score || a.slug.localeCompare(b.slug))
    .slice(0, 3).map(item => item.slug);
}

export async function comparisonCatalog(db: PrismaClient, locale: StoreLocale): Promise<ComparisonItem[]> {
  const products = await db.$transaction(async tx => {
    const listing = await queryListing(tx, locale, {...parseCatalogQuery({}), perPage: capacity}, {allSpecs: true});
    if (listing.total > capacity) throw new Error('Comparison catalog capacity exceeded');
    const translations = await tx.productTranslation.findMany({
      where: {locale, productId: {in: listing.products.map(product => product.id)}},
      select: {productId: true, description: true, product: {select: {primaryCategoryId: true,
        primaryCategory: {select: {parentId: true, translations: {where: {locale}, select: {name: true}}}}}}}
    });
    const copy = new Map(translations.map(row => [row.productId, row]));
    return listing.products.map(product => {
      const row = copy.get(product.id)!;
      const {first, range} = cardOffer(product);
      return {
        id: product.id, categoryId: row.product.primaryCategoryId, parentId: row.product.primaryCategory.parentId,
        category: row.product.primaryCategory.translations[0]?.name ?? '',
        name: product.name, slug: product.slug, description: row.description, image: product.images[0]?.url ?? null,
        price: first?.price ?? null, range, inStock: product.inStock, specs: product.specs ?? [],
        rating: product.rating, reviewCount: product.reviewCount
      };
    });
  }, {isolationLevel: 'RepeatableRead'});

  const index = packedIndex(products.map(product => ({...product, skus: []})));
  return products.map(product => {
    const {slug, name, description, category, image, price, range, inStock, specs, rating, reviewCount} = product;
    return {slug, name, description, category, image, price, range, inStock, specs, rating, reviewCount,
      matches: nearestModels(product, products, index)};
  });
}
