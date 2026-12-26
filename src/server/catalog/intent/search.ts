import 'server-only';
import type {PrismaClient, StoreLocale} from '@/generated/prisma/client';
import {cardOffer, parseCatalogQuery, type IntentResults} from '@/lib/catalog-query';
import {productionAccess} from '@/env/intent';
import {queryListing} from '../listing';
import {dimensions, fixtureIndex, fixtureVector} from './fixture';
import {rankProducts, type Candidate} from './ranking';

const maxCandidates = 128;

async function rank(db: PrismaClient, candidates: Candidate[], query: string, locale: StoreLocale, mode: 'fixture' | 'cloudflare') {
  if (mode === 'fixture') {
    return rankProducts(candidates, query, fixtureIndex(locale, candidates), dimensions, async text => fixtureVector(text));
  }
  const provider = await import('./cloudflare');
  const live = await (async () => {
    if (process.env.NODE_ENV !== 'production') return provider.liveIndex(candidates, process.env);
    const access = productionAccess();
    if (!access) return null;
    const {productionIndex} = await import('./production');
    return productionIndex(db, candidates, access);
  })().catch(() => null);
  // Never substitute the synthetic vocabulary when real inference is unavailable.
  return rankProducts(candidates, query, live?.index ?? new Map(), provider.dimensions, live?.encode, 4500, provider.cutoff);
}

export async function searchByIntent(db: PrismaClient, locale: StoreLocale, query: string,
  mode: 'fixture' | 'cloudflare' = 'fixture'): Promise<IntentResults> {
  const rows = await db.productTranslation.findMany({
    where: {locale, product: {status: 'PUBLISHED', variants: {some: {}}}},
    take: maxCandidates + 1,
    select: {productId: true, name: true, description: true, product: {select: {
      variants: {select: {sku: true}},
      primaryCategory: {select: {translations: {where: {locale}, select: {name: true}}}}
    }}}
  });
  if (rows.length > maxCandidates) throw new Error('Local search fixture capacity exceeded');
  const candidates = rows.map(({productId, name, description, product}) => ({
    id: productId, name, description, category: product.primaryCategory.translations[0]?.name ?? '',
    skus: product.variants.map(variant => variant.sku)
  }));
  const {ids, fallback} = await rank(db, candidates, query, locale, mode);
  if (!ids.length) return {fallback, products: []};

  // Recheck publication and translations after ranking. Prices and stock use the same rules as catalog cards.
  const listing = await db.$transaction(tx => queryListing(tx, locale, parseCatalogQuery({}), {productIds: ids}));
  const products = ids.flatMap(id => {
    const current = listing.products.find(product => product.id === id);
    if (!current) return [];
    const {slug, name, inStock, images} = current;
    const {first, range} = cardOffer(current);
    return [{slug, name, inStock, image: images[0]?.url ?? null, price: first?.price ?? null, range}];
  });
  // Keep relevance order within each availability group, including keyword fallback.
  products.sort((a, b) => Number(b.inStock) - Number(a.inStock));
  return {fallback, products};
}
