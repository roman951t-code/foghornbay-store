import {seedInformationPages} from './information-pages';
import {createHash} from 'node:crypto';
import type {Prisma, PrismaClient} from '../../src/generated/prisma/client';
import {locales, mediaUrl, type DemoCatalog} from './fixtures';
import {assertPerformanceIdentity} from '../../scripts/lib/performance-database';
import {guardCatalog, type CatalogTarget} from './hosted-target';
import type {StorefrontExamples} from './storefront-examples';

type Transaction = Prisma.TransactionClient;
type Hosted = {target: CatalogTarget; urls: Map<string, string>};
type Product = DemoCatalog['products'][number] & {imageSourceSlug?: string; listedAt?: Date};
export type SeedCatalog = Omit<DemoCatalog, 'products'> & {products: Product[]};
// UUIDv5 namespace owned by the demo dataset. Keep it and the identity keys stable.
const namespace = Buffer.from('8742f4d5c0f843ba86cd01a27246c61d', 'hex');

export function demoId(kind: 'category' | 'attribute' | 'value' | 'product' | 'variant' | 'media' | 'review' | 'customer', ...keys: string[]) {
  const bytes = createHash('sha1').update(namespace).update(JSON.stringify([kind, ...keys])).digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex', 0, 16);
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

async function seedCategories(tx: Transaction, data: SeedCatalog, updateVocabulary: boolean) {
  for (const [sortOrder, category] of data.taxonomy.categories.entries()) {
    const {key, parent} = category;
    const id = demoId('category', key);
    const fields = {
      parentId: parent === null ? null : demoId('category', parent), sortOrder,
      slugEn: data.translations.en.categories[key].slug, slugUk: data.translations.uk.categories[key].slug
    };
    await tx.category.upsert({where: {id}, create: {id, ...fields}, update: updateVocabulary ? fields : {}});
    for (const locale of locales) {
      const identity = {categoryId: id, locale};
      const {name} = data.translations[locale].categories[key];
      await tx.categoryTranslation.upsert({where: {categoryId_locale: identity}, create: {...identity, name}, update: updateVocabulary ? {name} : {}});
    }
  }
}

async function seedAttributes(tx: Transaction, data: SeedCatalog, updateVocabulary: boolean) {
  for (const [code, attribute] of Object.entries(data.translations.en.attributes)) {
    const attributeId = demoId('attribute', code);
    await tx.attributeDefinition.upsert({where: {id: attributeId}, create: {id: attributeId, code}, update: {}});
    for (const locale of locales) {
      const identity = {attributeId, locale};
      const {name} = data.translations[locale].attributes[code];
      await tx.attributeDefinitionTranslation.upsert({
        where: {attributeId_locale: identity}, create: {...identity, name}, update: updateVocabulary ? {name} : {}
      });
    }
    for (const value of Object.keys(attribute.values)) {
      const valueId = demoId('value', code, value);
      await tx.attributeValue.upsert({where: {id: valueId}, create: {id: valueId, attributeId, code: value}, update: {}});
      for (const locale of locales) {
        const identity = {valueId, locale};
        const label = data.translations[locale].attributes[code].values[value];
        await tx.attributeValueTranslation.upsert({where: {valueId_locale: identity}, create: {...identity, label}, update: updateVocabulary ? {label} : {}});
      }
    }
  }
}

async function seedProductDetails(tx: Transaction, data: SeedCatalog, product: Product, productId: string, hosted?: Hosted) {
  const {slug} = product;
  for (const locale of locales) {
    const {name, description} = data.translations[locale].products[slug];
    const identity = {productId, locale};
    await tx.productTranslation.upsert({
      where: {productId_locale: identity}, create: {...identity, name, description}, update: {name, description}
    });
  }
  for (const [code, value] of Object.entries(product.attributes)) {
    const valueId = demoId('value', code, value);
    // A correction to one fixture attribute replaces its previous value on this product.
    const otherDemoValues = Object.keys(data.translations.en.attributes[code].values)
      .filter(other => other !== value).map(other => demoId('value', code, other));
    await tx.productAttribute.deleteMany({where: {productId, valueId: {in: otherDemoValues}}});
    const identity = {productId, valueId};
    await tx.productAttribute.upsert({where: {productId_valueId: identity}, create: identity, update: {}});
  }
  for (const [sortOrder, kind] of product.media.entries()) {
    const mediaId = demoId('media', slug, kind);
    const path = mediaUrl(product.imageSourceSlug ?? slug, kind);
    const url = hosted ? hosted.urls.get(path) : path;
    if (!url) throw new Error('Missing reviewed gallery URL');
    const fields = {url, sortOrder};
    await tx.productMedia.upsert({where: {id: mediaId}, create: {id: mediaId, productId, ...fields}, update: fields});
    for (const locale of locales) {
      const alt = data.translations[locale].products[slug].alt[kind];
      const identity = {mediaId, locale};
      await tx.productMediaTranslation.upsert({where: {mediaId_locale: identity}, create: {...identity, alt}, update: {alt}});
    }
  }
}

async function seedProducts(tx: Transaction, data: SeedCatalog, hosted?: Hosted) {
  const added: Product[] = [];
  for (const product of data.products) {
    const {slug} = product;
    const id = demoId('product', slug);
    const primaryCategoryId = demoId('category', product.category);
    const defaultVariantId = demoId('variant', product.defaultSku);
    const previous = await tx.product.findUnique({where: {id}, select: {slug: true, primaryCategoryId: true, defaultVariantId: true}});
    if (!previous) {
      await tx.product.create({data: {id, slug, primaryCategoryId, createdAt: product.listedAt}});
      added.push(product);
    }
    for (const {sku, options, priceUsdCents, initialStock} of product.variants) {
      const variantId = demoId('variant', sku);
      const variant = await tx.productVariant.upsert({
        where: {id: variantId}, create: {id: variantId, productId: id, sku, options, priceUsdCents, stock: initialStock},
        update: {sku, options}, select: {productId: true}
      });
      if (variant.productId !== id) throw new Error('Fixture SKU belongs to another product: ' + sku);
    }
    await seedProductDetails(tx, data, product, id, hosted);
    if (!previous || previous.slug !== slug || previous.primaryCategoryId !== primaryCategoryId || previous.defaultVariantId !== defaultVariantId) {
      // Only a newly created product is automatically published. Respect later editorial status changes.
      await tx.product.update({where: {id}, data: {
        slug, primaryCategoryId, defaultVariantId, status: previous ? undefined : 'PUBLISHED',
        updatedAt: previous ? undefined : product.listedAt
      }});
    }
  }
  return added;
}

async function seedCollections(tx: Transaction, data: SeedCatalog) {
  const publishedAt = new Date('2026-01-01T00:00:00Z');
  for (const [sortOrder, {slug, productSlugs}] of data.taxonomy.collections.entries()) {
    await tx.collection.upsert({where: {slug}, create: {slug, sortOrder}, update: {sortOrder}});
    for (const locale of locales) {
      const identity = {collectionSlug: slug, locale};
      const {title, description} = data.translations[locale].collections[slug];
      await tx.collectionTranslation.upsert({
        where: {collectionSlug_locale: identity}, create: {...identity, title, description, publishedAt}, update: {title, description}
      });
    }
    for (const [position, productSlug] of productSlugs.entries()) {
      const identity = {collectionSlug: slug, productId: demoId('product', productSlug)};
      await tx.collectionProduct.upsert({
        where: {collectionSlug_productId: identity}, create: {...identity, sortOrder: position}, update: {sortOrder: position}
      });
    }
  }
}

// A review requires an active Customer. The reserved author has no usable email, phone, login or session.
export const exampleAuthor = 'catalog-demo-reviews';

// Only the explicit transition from the original dataset may change an existing stock count.
// Check every prior quantity in the write itself. A single conflict rolls the transaction back.
async function adoptExampleStock(tx: Transaction, {inventory}: StorefrontExamples) {
  for (const {sku, before, after} of inventory) {
    const result = await tx.productVariant.updateMany({
      where: {id: demoId('variant', sku), sku, stock: before}, data: {stock: after}
    });
    if (result.count !== 1) throw new Error('Expected original demo stock on every affected SKU');
  }
}

async function seedExamples(tx: Transaction, examples: StorefrontExamples, added: Product[]) {
  const customerId = demoId('customer', exampleAuthor);
  const author = await tx.user.findUnique({
    where: {id: exampleAuthor},
    select: {email: true, customer: {select: {id: true}}}
  });
  let {markdowns, reviews} = examples;
  if (author) {
    if (author.email !== exampleAuthor || author.customer?.id !== customerId) throw new Error('Demo author identity conflict');
    // Expand a previously seeded catalog without restoring withdrawn reviews or discounts.
    if (!added.length) return;
    const slugs = new Set(added.map(p => p.slug));
    const skus = new Set(added.flatMap(p => p.variants.map(v => v.sku)));
    markdowns = markdowns.filter(row => skus.has(row.sku));
    reviews = reviews.filter(row => slugs.has(row.slug));
  } else {
    await tx.user.create({
      data: {id: exampleAuthor, name: 'Demo', email: exampleAuthor, customer: {create: {id: customerId}}},
      select: {id: true}
    });
  }
  await tx.variantMarkdown.createMany({skipDuplicates: true, data: markdowns.map(({sku, basisPoints}) =>
    ({variantId: demoId('variant', sku), basisPoints}))});
  await tx.review.createMany({skipDuplicates: true, data: reviews.map(({slug, ...review}) => ({
    ...review, id: demoId('review', slug), productId: demoId('product', slug), customerId, status: 'PUBLISHED' as const
  }))});
}

export async function seedCatalog(db: PrismaClient, data: SeedCatalog, dataset: 'demo' | 'performance' | 'performance-fixture' | Hosted,
  examples?: StorefrontExamples, adoptStock = false) {
  const hosted = typeof dataset === 'object' ? dataset : undefined;
  // Only the remote operator makes thousands of network round trips in one atomic transaction.
  const remote = hosted && hosted.target !== 'fixture';
  const timeout = remote ? 30 * 60_000 : dataset === 'demo' ? 120_000 : 240_000;
  await db.$transaction(async tx => {
    if (hosted) await guardCatalog(db, tx, hosted.target);
    const performance = dataset === 'performance' || dataset === 'performance-fixture';
    if (performance) {
      const [identity] = await tx.$queryRaw<{name: string; role: string; schema: string}[]>`
        SELECT current_database() AS name, current_user AS role, current_schema() AS schema`;
      if (dataset === 'performance') assertPerformanceIdentity(identity);
      else if (identity.role !== 'store_test' || identity.schema !== 'public' || !/^store_e2e_[a-f0-9]{32}$/.test(identity.name)) {
        throw new Error('Refused disposable performance seed');
      }
    }
    // Serialize seed runs for this schema, including separate CLI processes.
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(13013, hashtext(current_schema()::text))`;
    if (adoptStock && examples) await adoptExampleStock(tx, examples);
    await seedCategories(tx, data, !performance);
    await seedAttributes(tx, data, !performance);
    const added = await seedProducts(tx, data, hosted);
    if (examples) await seedExamples(tx, examples, added);
    await seedCollections(tx, data);
    if (!performance) await seedInformationPages(tx);
    for (const [sortOrder, promo] of data.taxonomy.promotions.entries()) {
      const {slug, collection, startsAt, endsAt} = promo;
      await tx.promotion.upsert({where: {slug}, update: {}, create: {slug, collectionSlug: collection, startsAt, endsAt, sortOrder}});
      for (const locale of locales) {
        const identity = {promotionSlug: slug, locale};
        const copy = data.translations[locale].promotions[slug];
        await tx.promotionTranslation.upsert({where: {promotionSlug_locale: identity}, update: copy,
          create: {...identity, ...copy, publishedAt: startsAt}});
      }
    }
    await tx.coupon.createMany({data: [
      {code: 'DEMO10', currency: 'USD', percentBps: 1000, minimumSubtotalMinor: 2000n, maxDiscountMinor: 1500n},
      {code: 'DEMO5', currency: 'USD', fixedMinor: 500n}
    ], skipDuplicates: true});
    if (hosted) {
      // Abort instead of republishing a withdrawn model or deleting unexpected records.
      const photos = await tx.productMedia.findMany({select: {id: true, productId: true, url: true, sortOrder: true}});
      const byId = new Map(photos.map(photo => [photo.id, photo]));
      for (const {slug, media} of data.products) {
        for (const [index, kind] of media.entries()) {
          const photo = byId.get(demoId('media', slug, kind));
          if (!photo || photo.productId !== demoId('product', slug) || photo.sortOrder !== index ||
              photo.url !== hosted.urls.get(mediaUrl(slug, kind))) throw new Error('Unexpected gallery assignment');
        }
      }
      if (photos.length !== hosted.urls.size || await tx.product.count() !== 84 ||
          await tx.product.count({where: {status: 'PUBLISHED'}}) !== 84 ||
          await tx.productVariant.count() !== data.products.flatMap(p => p.variants).length) {
        throw new Error('Unexpected hosted inventory or publication state');
      }
    }
  }, {maxWait: 20_000, timeout});
  return {
    products: data.products.length, variants: data.products.reduce((n, p) => n + p.variants.length, 0),
    categories: data.taxonomy.categories.length, collections: data.taxonomy.collections.length,
    photos: data.products.reduce((n, p) => n + p.media.length, 0)
  };
}
