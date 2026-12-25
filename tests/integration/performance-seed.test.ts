import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {Prisma, type PrismaClient} from '@/generated/prisma/client';
import {seedCatalog} from '../../prisma/seed/catalog';
import {demoId, seedDemoCatalog} from '../../prisma/seed/demo';
import {loadDemoCatalog, locales, mediaUrl} from '../../prisma/seed/fixtures';
import {buildPerformanceCatalog, seedPerformanceCatalog} from '../../prisma/seed/performance';
import {preparePerformanceDatabase} from '../../scripts/lib/performance-database';
import {basket, db as ordinary, pricedQuote, receiptData, setupCommerce, teardownCommerce} from './commerce-fixture';
import {temporaryDatabase} from './temporary-database';

const source = await loadDemoCatalog();
const templates = new Map(source.products.map(p => [p.slug, p]));

async function assetSnapshot() {
  const dir = 'public/demo-catalog';
  const files = (await readdir(dir)).sort();
  return Promise.all(files.map(async name => [name, createHash('sha256').update(await readFile(join(dir, name))).digest('hex')]));
}

async function catalogSnapshot(db: PrismaClient) {
  const tables = ['Category', 'CategoryTranslation', 'AttributeDefinition', 'AttributeDefinitionTranslation',
    'AttributeValue', 'AttributeValueTranslation', 'Product', 'ProductTranslation', 'ProductVariant', 'ProductAttribute',
    'ProductMedia', 'ProductMediaTranslation', 'Collection', 'CollectionTranslation', 'CollectionProduct', 'Promotion', 'PromotionTranslation'];
  return Promise.all(tables.map(async table => {
    const identifier = Prisma.raw('"' + table + '"');
    const rows = await db.$queryRaw<{digest: string}[]>`SELECT md5(to_jsonb(t)::text) AS digest FROM ${identifier} t ORDER BY digest`;
    return rows.map(row => row.digest);
  }));
}

describe('performance fixture generation', () => {
  it('assigns stable identities, image sources and localized model names regardless of input product order', () => {
    const first = buildPerformanceCatalog(source);
    expect(buildPerformanceCatalog({...source, products: [...source.products].reverse()})).toEqual(first);
    expect(new Set(first.products.map(p => p.slug)).size).toBe(1000);
    const skus = first.products.flatMap(p => p.variants.map(v => v.sku));
    expect(new Set(skus).size).toBe(skus.length);
    for (const locale of locales) {
      expect(new Set(Object.values(first.translations[locale].products).map(p => p.name)).size).toBe(1000);
    }
  });

  it('rejects a missing or misdirected test URL and CLI target overrides before opening a connection', () => {
    const dev = 'postgresql://store_app:fixture-marker@127.0.0.1:56432/store_fullstack';
    const remote = 'postgresql://store_test:fixture-marker@invalid.example:56433/store_fullstack_test';
    for (const [url, args, expected] of [
      ['', [], 'Refused database operation'], [dev, [], 'Refused database operation'],
      [remote, [], 'Refused database operation'], [dev, ['--url', dev], 'Usage:']
    ] as const) {
      const result = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/seed-performance.ts', ...args], {
        env: {NODE_ENV: 'test', TEST_DATABASE_URL: url, DATABASE_URL: dev}, encoding: 'utf8'
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(expected);
      expect(result.stderr).not.toContain('fixture-marker');
    }
  });
});

describe('designated performance database', () => {
  let url: string;
  let storage: ReturnType<typeof temporaryDatabase>;
  beforeAll(async () => {
    url = await preparePerformanceDatabase(process.env.TEST_DATABASE_URL);
    storage = temporaryDatabase(url);
    await storage.migrate();
    await setupCommerce();
  }, 60_000);
  afterAll(async () => {
    try {await storage?.close();} finally {await teardownCommerce();}
  });

  it('refuses writes through a live connection to the ordinary test database', async () => {
    const before = await catalogSnapshot(ordinary);
    await expect(seedPerformanceCatalog(ordinary)).rejects.toThrow('Refused performance seed');
    await expect(seedCatalog(ordinary, buildPerformanceCatalog(source), 'performance-fixture'))
      .rejects.toThrow('Refused disposable performance seed');
    expect(await catalogSnapshot(ordinary)).toEqual(before);
  });

  it('rolls back the catalog transaction if an unrelated product owns a generated slug', async () => {
    const isolated = temporaryDatabase(url);
    try {
      await isolated.migrate();
      const category = await isolated.db.category.create({data: {slugEn: 'existing', slugUk: 'existing'}});
      const collision = buildPerformanceCatalog(source).products[2];
      await isolated.db.product.create({data: {slug: collision.slug, primaryCategoryId: category.id}});
      const before = await catalogSnapshot(isolated.db);
      await expect(seedPerformanceCatalog(isolated.db)).rejects.toMatchObject({code: 'P2002'});
      expect(await catalogSnapshot(isolated.db)).toEqual(before);
    } finally {
      await isolated.close();
    }
  }, 60_000);

  it('repeats the full seed with both locales and the original images while retaining populated demo and order data', async () => {
    const db = storage.db;
    await seedDemoCatalog(db);
    const first = source.products[0];
    await db.categoryTranslation.update({where: {categoryId_locale: {categoryId: demoId('category', first.category), locale: 'en'}},
      data: {name: 'Owner category edit'}});
    await db.productVariant.update({where: {sku: first.defaultSku}, data: {priceUsdCents: {increment: 125}, stock: 1}});
    const demo = await catalogSnapshot(db);
    const assets = await assetSnapshot();
    const item = await basket();
    const order = await ordinary.order.create({data: receiptData(item, await pricedQuote(item))});
    const receipt = () => ordinary.order.findUniqueOrThrow({where: {id: order.id}, include: {quote: true, items: true, payment: true, events: true}});
    const originalReceipt = await receipt();

    const result = await seedPerformanceCatalog(db);
    expect(result).toMatchObject({products: 1000, imageFiles: assets.length});
    const saved = await catalogSnapshot(db);
    // Every row that existed before the performance seed must still contain exactly the same data.
    for (const [i, table] of demo.entries()) {
      const present = new Set(saved[i]);
      expect(table.every(hash => present.has(hash))).toBe(true);
    }
    const products = await db.product.findMany({where: {slug: {startsWith: 'perf-'}}, include: {
      variants: true, translations: true, media: {orderBy: {sortOrder: 'asc'}, include: {translations: true}}
    }});
    expect(products).toHaveLength(1000);
    expect(products.flatMap(p => p.variants)).toHaveLength(result.variants);
    expect(products.flatMap(p => p.media)).toHaveLength(result.imageReferences);
    const sharedUrls = new Set<string>();
    for (const row of products) {
      const templateSlug = /^perf-(.+)-p\d+$/.exec(row.slug)![1];
      const template = templates.get(templateSlug)!;
      expect(row.primaryCategoryId).toBe(demoId('category', template.category));
      expect(row.status).toBe('PUBLISHED');
      expect(row.variants.some(v => v.id === row.defaultVariantId)).toBe(true);
      expect(row.translations.map(t => t.locale).sort()).toEqual(['en', 'uk']);
      expect(row.media.map(m => m.url)).toEqual(template.media.map(kind => mediaUrl(templateSlug, kind)));
      for (const [i, image] of row.media.entries()) {
        sharedUrls.add(image.url);
        for (const locale of locales) {
          const copy = source.translations[locale].products[templateSlug];
          expect(image.translations.find(t => t.locale === locale)?.alt).toBe(copy.alt[template.media[i]]);
        }
      }
    }
    expect([...sharedUrls].sort()).toEqual(assets.map(([file]) => '/demo-catalog/' + file));
    expect(await seedPerformanceCatalog(db)).toEqual(result);
    expect(await catalogSnapshot(db)).toEqual(saved);
    expect(await assetSnapshot()).toEqual(assets);
    expect(await receipt()).toEqual(originalReceipt);
  }, 210_000);
});
