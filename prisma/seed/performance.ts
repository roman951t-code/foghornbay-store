import type {PrismaClient} from '../../src/generated/prisma/client';
import {seedCatalog, type SeedCatalog} from './catalog';
import {loadDemoCatalog, locales, mediaUrl, type DemoCatalog} from './fixtures';

const productCount = 1_000;
const catalogStart = Date.UTC(2025, 0, 1);

export function buildPerformanceCatalog(source: DemoCatalog): SeedCatalog {
  const templates = new Map(source.products.map(product => [product.slug, product]));
  const slugs = [...templates.keys()].sort();
  const editions = new Map(slugs.map(slug => [slug, [] as string[]]));
  const data: SeedCatalog = {
    products: [],
    taxonomy: {categories: source.taxonomy.categories, collections: [], promotions: []},
    translations: {
      en: {...source.translations.en, products: {}, collections: {}, promotions: {}},
      uk: {...source.translations.uk, products: {}, collections: {}, promotions: {}}
    }
  };

  for (let i = 0; i < productCount; i++) {
    const template = templates.get(slugs[i % slugs.length])!;
    const edition = Math.floor(i / slugs.length) + 1;
    const model = 'P' + String(edition).padStart(2, '0');
    const slug = 'perf-' + template.slug + '-' + model.toLowerCase();
    const skuFor = (sku: string) => 'PERF-' + sku + '-' + model;
    data.products.push({
      ...template, slug, imageSourceSlug: template.slug, listedAt: new Date(catalogStart + i * 3_600_000),
      defaultSku: skuFor(template.defaultSku),
      variants: template.variants.map(variant => ({
        ...variant, sku: skuFor(variant.sku),
        priceUsdCents: Math.min(2_147_483_647, variant.priceUsdCents + 25 * ((edition - 1) % 11)),
        initialStock: variant.initialStock === 0 || edition % 11 === 0 ? 0 : Math.max(1, variant.initialStock - (edition - 1) % 5)
      }))
    });
    editions.get(template.slug)!.push(slug);
    for (const locale of locales) {
      const copy = source.translations[locale].products[template.slug];
      data.translations[locale].products[slug] = {...copy, name: copy.name + ' ' + model};
    }
  }

  for (const collection of source.taxonomy.collections) {
    const slug = collection.slug.replace(/^demo-/, 'perf-');
    const productSlugs = collection.productSlugs.flatMap(template => editions.get(template)!);
    data.taxonomy.collections.push({slug, productSlugs});
    for (const locale of locales) {
      data.translations[locale].collections[slug] = source.translations[locale].collections[collection.slug];
    }
  }
  for (const promotion of source.taxonomy.promotions) {
    const slug = promotion.slug.replace(/^demo-/, 'perf-');
    data.taxonomy.promotions.push({...promotion, slug, collection: promotion.collection.replace(/^demo-/, 'perf-')});
    for (const locale of locales) data.translations[locale].promotions[slug] = source.translations[locale].promotions[promotion.slug];
  }
  return data;
}

export async function seedPerformanceCatalog(db: PrismaClient) {
  const data = buildPerformanceCatalog(await loadDemoCatalog());
  const {photos: imageReferences, ...counts} = await seedCatalog(db, data, 'performance');
  const imageFiles = new Set(data.products.flatMap(p => p.media.map(kind => mediaUrl(p.imageSourceSlug ?? p.slug, kind))));
  return {...counts, imageReferences, imageFiles: imageFiles.size};
}
