import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {storefrontExamples} from '../../prisma/seed/storefront-examples';
import {demoId, seedDemoCatalog} from '../../prisma/seed/demo';
import {refreshDemoPolicies} from '../../prisma/seed/information-pages';
import previousEn from '../../prisma/fixtures/demo/pages-2026-12-04.en.json';
import previousUk from '../../prisma/fixtures/demo/pages-2026-12-04.uk.json';
import pagesEn from '../../prisma/fixtures/demo/pages.en.json';
import pagesUk from '../../prisma/fixtures/demo/pages.uk.json';
import {loadDemoCatalog, locales, mediaUrl, validateDemoCatalog, type DemoCatalog} from '../../prisma/seed/fixtures';
import {articles as slugs} from '../../scripts/verification/artifact.mjs';
import {informationPages, type InformationSlug} from '@/lib/information-pages';
import {parseCatalogQuery, promotionalSelection} from '@/lib/catalog-query';
import sources from '../../prisma/fixtures/demo/media-sources.json';
import {
  basket, buyer, createFixtureQuote, db, payloadHash, pricedQuote, receiptData, setupCommerce, teardownCommerce
} from './commerce-fixture';

vi.mock('server-only', () => ({}));
const {getPublicHomeFeatures, getPublicPage, listInformationPages, listPublicCollections} = await import('@/server/content/public-content');
const {getCatalogNavigation} = await import('@/server/catalog/category-tree');
const {queryListing} = await import('@/server/catalog/listing');
let data: DemoCatalog;

function receipt(id: string) {
  return db.order.findUniqueOrThrow({where: {id}, include: {items: true, quote: true, events: true, payment: true}});
}
let priorReceipt: Awaited<ReturnType<typeof receipt>>;

beforeAll(async () => {
  data = storefrontExamples(await loadDemoCatalog()).data;
  await setupCommerce();
  const source = await basket();
  const quote = await pricedQuote(source);
  const order = await db.order.create({data: receiptData(source, quote)});
  priorReceipt = await receipt(order.id);
  await seedDemoCatalog(db);
}, 60_000);
afterAll(teardownCommerce);

describe('reviewed catalog fixtures', () => {
  it('rejects a wrong database or unknown target at the CLI before opening a connection', () => {
    for (const [args, target, message] of [
      [['dev'], 'dev', 'expected the isolated local dev database'],
      [['test'], 'test', 'expected the isolated local test database'],
      [['dev', '--policies-only'], 'dev', 'expected the isolated local dev database'],
      [['test', '--policies-only'], 'test', 'expected the isolated local test database'],
      [['production'], 'dev', 'Expected one demo seed target'],
      [['dev', '--policies-only', '--all'], 'dev', 'Expected one demo seed target'],
      [['dev', 'test'], 'dev', 'Expected one demo seed target']
    ] as const) {
      const url = 'postgresql://example:fixture-marker@invalid.example/catalog';
      const env: NodeJS.ProcessEnv = {NODE_ENV: 'test', [target === 'dev' ? 'DATABASE_URL' : 'TEST_DATABASE_URL']: url};
      const run = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/seed-demo.ts', ...args], {env, encoding: 'utf8'});
      expect(run.status).toBe(1);
      expect(run.stderr).toContain(message);
      expect(run.stderr).not.toContain('fixture-marker');
    }
  });

  it('has one source per primary photo and one detail source for every secondary photo', () => {
    const originals = Object.keys(sources.photographs);
    const generated = Object.keys(sources.generated.subjects);
    expect([...originals, ...generated].sort()).toEqual(data.products.map(p => p.slug).sort());
    expect(new Set(Object.values(sources.photographs)).size).toBe(originals.length);
    for (const url of Object.values(sources.photographs)) expect(url).toMatch(/^https:\/\/images\.unsplash\.com\/photo-[\w-]+$/);
    expect(Object.keys(sources.generated.detailPrompts).sort()).toEqual(data.products.filter(p => p.media.includes('detail')).map(p => p.slug).sort());
  });

  it('rejects incomplete copy and alt text in either language', () => {
    for (const locale of locales) {
      const broken = structuredClone(data);
      const text = broken.translations[locale].products['arco-studio'];
      delete text.alt.detail;
      expect(() => validateDemoCatalog(broken)).toThrow(/photo text/);
      text.alt.detail = 'Detail';
      text.description = '  ';
      expect(() => validateDemoCatalog(broken)).toThrow();
    }
  });

  it('rejects duplicate SKUs, option combinations, invalid defaults, missing attributes and unknown collection members', () => {
    const cases: [(catalog: DemoCatalog) => void, RegExp][] = [
      [d => {d.products[1].variants[0].sku = d.products[0].variants[0].sku;}, /Duplicate SKU/],
      [d => {d.products[0].variants[1].options = d.products[0].variants[0].options;}, /option combination/],
      [d => {d.products[0].defaultSku = 'FB-UNKNOWN';}, /default SKU/],
      [d => {delete d.products[0].attributes.driver;}, /required attribute/],
      [d => {d.products[0].attributes.driver = 'unknown';}, /attribute value/],
      [d => {d.taxonomy.collections[0].productSlugs.push('missing');}, /Unknown product/]
    ];
    for (const [change, message] of cases) {
      const broken = structuredClone(data);
      change(broken);
      expect(() => validateDemoCatalog(broken)).toThrow(message);
    }
  });

  it('rejects cyclic, missing or ambiguous category paths', () => {
    for (const parent of ['headphones', 'does-not-exist']) {
      const broken = structuredClone(data);
      broken.taxonomy.categories[0].parent = parent;
      expect(() => validateDemoCatalog(broken)).toThrow(/parent before category/);
    }
    for (const locale of locales) {
      const broken = structuredClone(data);
      const categories = broken.translations[locale].categories;
      categories.earbuds.slug = categories.headphones.slug;
      expect(() => validateDemoCatalog(broken)).toThrow(/sibling segment/);
    }
  });
});

describe('demo catalog in PostgreSQL', () => {
  it('publishes both locales, own default SKUs, distinct stock states, attributes and ordered photos', async () => {
    const products = await db.product.findMany({
      where: {slug: {in: data.products.map(p => p.slug)}},
      include: {variants: {include: {markdown: true}}, reviews: true, translations: true,
        attributes: {include: {value: {include: {attribute: true}}}},
        media: {orderBy: {sortOrder: 'asc'}, include: {translations: true}}}
    });
    expect(products).toHaveLength(42);
    expect(products.filter(p => p.variants.every(v => v.markdown))).toHaveLength(14);
    expect(products.filter(p => p.reviews.length === 1)).toHaveLength(14);
    expect(products.flatMap(p => p.reviews)).toHaveLength(14);
    expect(products.flatMap(p => p.variants)).toHaveLength(72);
    expect(products.flatMap(p => p.media)).toHaveLength(45);
    expect(products.filter(p => p.variants.every(v => v.stock === 0)).map(p => p.slug).sort()).toEqual(['axis-pad', 'canvas-eight', 'cove-mini', 'forge-tower', 'grain-drive', 'lounge-screen', 'orbit-pad', 'reserve-10']);
    const expected = new Map(data.products.map(p => [p.slug, p]));
    for (const row of products) {
      const p = expected.get(row.slug)!;
      expect(row).toMatchObject({id: demoId('product', p.slug), primaryCategoryId: demoId('category', p.category),
        status: 'PUBLISHED', defaultVariantId: demoId('variant', p.defaultSku)});
      expect(Object.fromEntries(row.attributes.map(({value}) => [value.attribute.code, value.code]))).toEqual(p.attributes);
      expect(row.variants).toHaveLength(p.variants.length);
      for (const v of p.variants) expect(row.variants).toContainEqual(expect.objectContaining({
        id: demoId('variant', v.sku), sku: v.sku, stock: v.initialStock, priceUsdCents: v.priceUsdCents, options: v.options, gtin: null
      }));
      expect(row.translations).toHaveLength(2);
      for (const locale of locales) {
        const {name, description, alt} = data.translations[locale].products[p.slug];
        expect(row.translations).toContainEqual(expect.objectContaining({locale, name, description}));
        expect(row.media.map(m => m.url)).toEqual(p.media.map(kind => mediaUrl(p.slug, kind)));
        for (const [i, kind] of p.media.entries()) {
          expect(row.media[i].translations).toContainEqual(expect.objectContaining({locale, alt: alt[kind]}));
        }
      }
    }
  });

  it('fills at least nine home departments with translated, shoppable subcategories', async () => {
    for (const locale of locales) {
      const [root] = await getCatalogNavigation(db, locale);
      expect(root.children.length).toBeGreaterThanOrEqual(9);
      expect(root.productCount).toBe(data.products.length);
      for (const department of root.children) {
        expect(department.children.length).toBeGreaterThan(0);
        for (const group of department.children) {
          expect(group.productCount).toBeGreaterThan(0);
          expect(group.products.length).toBeGreaterThan(0);
          expect(group.href.startsWith(department.href + '/')).toBe(true);
        }
      }
    }
  });

  it('resolves the deep tree, translated attribute vocabulary and public collections in both languages', async () => {
    const categories = await db.category.findMany({include: {translations: true}});
    const byId = new Map(categories.map(c => [c.id, c]));
    const attributes = await db.attributeDefinition.findMany({include: {translations: true, values: {include: {translations: true}}}});
    expect(attributes).toHaveLength(25);
    expect(attributes.flatMap(a => a.values)).toHaveLength(102);
    const members = await db.collectionProduct.findMany({
      orderBy: {sortOrder: 'asc'}, select: {collectionSlug: true, product: {select: {slug: true}}}
    });
    for (const c of data.taxonomy.collections) {
      expect(members.filter(row => row.collectionSlug === c.slug).map(row => row.product.slug)).toEqual(c.productSlugs);
    }
    for (const locale of locales) {
      const text = data.translations[locale];
      for (const c of data.taxonomy.categories) {
        const row = byId.get(demoId('category', c.key))!;
        expect(row.parentId).toEqual(c.parent && demoId('category', c.parent));
        expect(locale === 'uk' ? row.slugUk : row.slugEn).toBe(text.categories[c.key].slug);
        expect(row.translations).toContainEqual(expect.objectContaining({locale, name: text.categories[c.key].name}));
      }
      let node = byId.get(demoId('category', 'headphones'));
      const path = [];
      while (node) {
        path.unshift(locale === 'uk' ? node.slugUk : node.slugEn);
        node = node.parentId ? byId.get(node.parentId) : undefined;
      }
      expect(path).toEqual(['electronics', 'audio', 'listening', 'headphones'].map(key => text.categories[key].slug));
      for (const a of attributes) {
        expect(a.translations).toContainEqual(expect.objectContaining({locale, name: text.attributes[a.code].name}));
        for (const v of a.values) expect(v.translations).toContainEqual(expect.objectContaining({locale, label: text.attributes[a.code].values[v.code]}));
      }
      const at = new Date('2026-02-01T00:00:00Z');
      const collections = await listPublicCollections(db, locale, at);
      for (const c of data.taxonomy.collections) {
        expect(collections).toContainEqual({...text.collections[c.slug], slug: c.slug});
        const query = parseCatalogQuery({collection: c.slug, perPage: '50'});
        const listing = await db.$transaction(tx => queryListing(tx, locale, query, {at}));
        expect(listing.products.map(product => product.slug).sort()).toEqual([...c.productSlugs].sort());
      }
    }
  });

  it('publishes all nine baseline articles with localized headings, stable anchors and ordered related links', async () => {
    const at = new Date('2026-12-05T00:00:00Z');
    for (const locale of locales) {
      const menu = await listInformationPages(db, locale, at);
      expect(menu.map(row => row.slug).sort()).toEqual([...slugs].sort());
      for (const {slug, title} of menu) {
        const page = await getPublicPage(db, slug, locale, at);
        const policy = Object.hasOwn(previousEn, slug);
        expect(page).toMatchObject({title, hasAlternate: true, updatedAt: new Date(policy ? '2026-12-15' : '2026-12-04')});
        const sections = page!.sections;
        expect(sections.length).toBeGreaterThan(1);
        expect(new Set(sections.map(section => section.anchor)).size).toBe(sections.length);
        expect(page!.related.map(link => link.slug)).toEqual(informationPages[slug as InformationSlug]);
        const other = await getPublicPage(db, slug, locale === 'uk' ? 'en' : 'uk', at);
        expect(other!.sections.map(section => section.anchor)).toEqual(sections.map(section => section.anchor));
        expect(other!.title).not.toBe(title);
        if (['faq', 'return-refund'].includes(slug)) expect(sections.map(section => section.body).join(' ')).toContain('14');
      }
    }
  });

  it('refreshes only exact stock policies in both languages and leaves withdrawn or edited copies alone', async () => {
    const date = new Date('2026-12-04');
    for (const [locale, old, current] of [['en', previousEn, pagesEn], ['uk', previousUk, pagesUk]] as const) {
      const pageSlug = 'privacy-policy';
      const where = {pageSlug_locale: {pageSlug, locale}};
      const original = {...old[pageSlug], publishedAt: date, updatedAt: date};
      const row = () => db.contentPageTranslation.findUniqueOrThrow({where});
      const before = await row();
      try {
        for (const edit of [{publishedAt: null}, {publishedAt: new Date('2030-01-01')}, {title: 'Edited'},
          {updatedAt: new Date('2026-12-05')}, {sections: [...original.sections, {anchor: 'custom', heading: 'New', body: 'Edited'}]}]) {
          const edited = await db.contentPageTranslation.update({where, data: {...original, ...edit}});
          expect(await refreshDemoPolicies(db)).toBe(0);
          expect(await row()).toEqual(edited);
        }
        await db.contentPageTranslation.update({where, data: original});
        await seedDemoCatalog(db);
        expect(await row()).toEqual({...before, ...current[pageSlug], updatedAt: new Date('2026-12-15')});
        expect(await refreshDemoPolicies(db)).toBe(0);
      } finally {
        await db.contentPageTranslation.update({where, data: {...current[pageSlug], publishedAt: before.publishedAt, updatedAt: before.updatedAt}});
      }
    }
  });

  it('preserves withdrawn and edited translations on reseed and removes their public destinations in that locale', async () => {
    const at = new Date('2026-12-05T00:00:00Z');
    const where = {pageSlug_locale: {pageSlug: 'shipping-terms', locale: 'en' as const}};
    const previous = await db.contentPageTranslation.findUniqueOrThrow({where});
    try {
      const edited = await db.contentPageTranslation.update({where, data: {title: 'Delivery draft', publishedAt: null}});
      await seedDemoCatalog(db);
      expect(await db.contentPageTranslation.findUniqueOrThrow({where})).toEqual(edited);
      expect(await getPublicPage(db, 'shipping-terms', 'en', at)).toBeNull();
      expect(await getPublicPage(db, 'shipping-terms', 'uk', at)).toMatchObject({hasAlternate: false});
      expect((await listInformationPages(db, 'en', at)).some(page => page.slug === 'shipping-terms')).toBe(false);
      expect((await getPublicPage(db, 'faq', 'en', at))!.related.some(link => link.slug === 'shipping-terms')).toBe(false);
    } finally {
      await db.contentPageTranslation.update({where, data: {title: previous.title, publishedAt: previous.publishedAt}});
    }
  });

  it('builds both public home pages from scheduled promotions and ordered editorial cards', async () => {
    const at = new Date('2026-12-04T00:00:00Z');
    const available = new Set(data.products.filter(p => p.variants.some(v => v.initialStock > 0)).map(p => p.slug));
    for (const locale of locales) {
      const home = await getPublicHomeFeatures(db, locale, at);
      expect(home.rails.map(rail => rail.slug)).toEqual(data.taxonomy.collections.slice(0, 4).map(c => c.slug));
      for (const [i, rail] of home.rails.entries()) {
        expect(rail.title).toBe(data.translations[locale].collections[rail.slug].title);
        expect(rail.products.map(product => product.slug)).toEqual(data.taxonomy.collections[i].productSlugs.filter(slug => available.has(slug)).slice(0, 10));
        expect(rail.products.every(p => p.inStock)).toBe(true);
      }
      expect(home.promotions).toHaveLength(5);
      const covers = new Map(data.taxonomy.collections.map(c => [c.slug, mediaUrl(c.productSlugs[0], 'main')]));
      expect(home.promotions).toEqual(data.taxonomy.promotions.map(promo => ({
        slug: promo.slug, title: data.translations[locale].promotions[promo.slug].title,
        description: data.translations[locale].promotions[promo.slug].description,
        image: covers.get(promo.collection),
        action: {label: data.translations[locale].promotions[promo.slug].actionLabel, collectionSlug: promo.collection}
      })));
    }
    expect((await getPublicHomeFeatures(db, 'en', new Date('2027-04-01T00:00:00Z'))).promotions).toEqual([]);
  });

  it('uses one in-stock promotional selection for the home carousel, listing and counts', async () => {
    const at = new Date('2026-12-04T00:00:00Z');
    const promoted = new Set(data.taxonomy.collections.flatMap(collection => collection.productSlugs));
    const expected = data.products.filter(p => promoted.has(p.slug) && p.variants.some(v => v.initialStock > 0));
    for (const locale of locales) {
      const query = parseCatalogQuery({...promotionalSelection, perPage: '50'});
      const grid = await db.$transaction(tx => queryListing(tx, locale, query, {at}));
      expect(grid.total).toBe(expected.length);
      expect(grid.facets.inStock).toBe(expected.length);
      expect(grid.products.map(p => p.slug).sort()).toEqual(expected.map(p => p.slug).sort());
      const home = await getPublicHomeFeatures(db, locale, at);
      expect(home.promotional).toEqual(grid.products.slice(0, 10));
    }
    const expired = new Date('2027-04-01T00:00:00Z');
    expect((await getPublicHomeFeatures(db, 'uk', expired)).promotional).toEqual([]);
    const grid = await db.$transaction(tx => queryListing(tx, 'uk', parseCatalogQuery(promotionalSelection), {at: expired}));
    expect(grid.total).toBe(0);
  });

  it('fills all ten slots after applying publication and availability filters', async () => {
    const [first, second] = data.taxonomy.collections;
    const at = new Date('2026-12-04T00:00:00Z');
    const where = {collectionSlug_locale: {collectionSlug: second.slug, locale: 'en' as const}};
    const previous = await db.collectionTranslation.findUniqueOrThrow({where});
    const extras = data.products.filter(p => !first.productSlugs.includes(p.slug)).slice(0, 12);
    await db.collectionProduct.createMany({data: extras.map((p, i) => ({
      collectionSlug: first.slug, productId: demoId('product', p.slug), sortOrder: i + 100
    }))});
    try {
      await db.collectionTranslation.update({where, data: {publishedAt: null}});
      const home = await getPublicHomeFeatures(db, 'en', at);
      expect(home.rails.some(rail => rail.slug === second.slug)).toBe(false);
      const promo = data.taxonomy.promotions.find(p => p.collection === second.slug)!;
      expect(home.promotions.find(p => p.slug === promo.slug)).toMatchObject({image: null, action: {collectionSlug: null}});
      const available = new Set(data.products.filter(p => p.variants.some(v => v.initialStock > 0)).map(p => p.slug));
      const expected = [...first.productSlugs, ...extras.map(p => p.slug)].filter(slug => available.has(slug));
      expect(home.rails[0].products.map(p => p.slug)).toEqual(expected.slice(0, 10));
      expect((await getPublicHomeFeatures(db, 'uk', at)).rails.some(rail => rail.slug === second.slug)).toBe(true);
    } finally {
      await db.collectionTranslation.update({where, data: {publishedAt: previous.publishedAt}});
      await db.collectionProduct.deleteMany({where: {collectionSlug: first.slug, productId: {in: extras.map(p => demoId('product', p.slug))}}});
    }
  });

  it('preserves orders, live stock, repricing and editorial state across concurrent repeat runs', async () => {
    expect(await receipt(priorReceipt.id)).toEqual(priorReceipt);
    const {customerId, email} = await buyer();
    const p = data.products[0];
    const sku = await db.productVariant.findUniqueOrThrow({where: {sku: p.defaultSku}});
    const line = await db.cartLine.create({data: {customerId, variantId: sku.id, quantity: 1}});
    const cart = await db.cart.findUniqueOrThrow({where: {customerId}});
    const rate = await db.exchangeRate.findFirstOrThrow();
    expect(await db.coupon.findUniqueOrThrow({where: {code: 'DEMO5'}})).toMatchObject({currency: 'USD', fixedMinor: 500n});
    expect(await db.coupon.findUniqueOrThrow({where: {code: 'DEMO10'}})).toMatchObject({
      currency: 'USD', percentBps: 1000, minimumSubtotalMinor: 2000n, maxDiscountMinor: 1500n
    });
    const editedCoupon = await db.coupon.update({where: {code: 'DEMO10'}, data: {enabled: false, maxUses: 12}});
    const quote = await createFixtureQuote({customerId, cartVersion: cart.version, locale: 'en', currency: 'USD',
      fxVersion: rate.version, shippingMethod: 'demo-pickup', shippingAddress: {city: 'Demo City', addressLine1: '1 Sample Street', countryCode: 'UA'}});
    const amount = BigInt(sku.priceUsdCents);
    await db.checkoutItem.create({data: {quoteId: quote.id, cartLineId: line.id, cartLineVersion: line.version, productId: sku.productId,
      variantId: sku.id, sku: sku.sku, options: p.variants.find(v => v.sku === sku.sku)!.options,
      productName: data.translations.en.products[p.slug].name, quantity: 1, baseUnitUsdCents: sku.priceUsdCents, unitPriceMinor: amount}});
    const {revision} = await db.checkoutQuote.findUniqueOrThrow({where: {id: quote.id}});
    const order = await db.order.create({data: {customerId, quoteId: quote.id, quoteRevision: revision, idempotencyKey: randomUUID(),
      payloadHash, recipientName: 'Demo Buyer', contactEmail: email, subtotalMinor: amount, totalMinor: amount, discountMinor: 0n}});
    const frozen = await receipt(order.id);
    expect(frozen.items[0].variantId).toBe(sku.id);
    expect(frozen.payment?.status).toBe('PENDING');
    expect(frozen.events).toHaveLength(1);
    const changedSku = await db.productVariant.update({where: {id: sku.id}, data: {stock: {decrement: 1}, priceUsdCents: {increment: 125}}});
    const archived = await db.product.update({where: {id: sku.productId}, data: {status: 'ARCHIVED'}});
    try {
      const before = await catalogIdentity();
      await Promise.all([seedDemoCatalog(db), seedDemoCatalog(db)]);
      expect(await catalogIdentity()).toEqual(before);
      expect(await db.coupon.findUniqueOrThrow({where: {code: 'DEMO10'}})).toEqual(editedCoupon);
      expect(await db.exchangeRate.findMany()).toEqual([rate]);
      expect(await db.productVariant.findUniqueOrThrow({where: {id: sku.id}})).toEqual(changedSku);
      expect(await db.product.findUniqueOrThrow({where: {id: sku.productId}})).toEqual(archived);
      expect(await receipt(order.id)).toEqual(frozen);
      expect(await receipt(priorReceipt.id)).toEqual(priorReceipt);
    } finally {
      await db.product.update({where: {id: sku.productId}, data: {status: 'PUBLISHED'}});
      await db.productVariant.update({where: {id: sku.id}, data: {stock: sku.stock, priceUsdCents: sku.priceUsdCents}});
    }
  }, 90_000);

  it('rolls back earlier catalog edits if an unrelated product already owns a fixture slug', async () => {
    const first = data.products[0], last = data.products.at(-1)!;
    const textKey = {productId_locale: {productId: demoId('product', first.slug), locale: 'en' as const}};
    const lastId = demoId('product', last.slug);
    const manual = 'Manually edited title';
    await db.productTranslation.update({where: textKey, data: {name: manual}});
    const displaced = await db.product.update({where: {id: lastId}, data: {slug: 'displaced-demo-product'}});
    const unrelated = await db.product.create({data: {slug: last.slug, primaryCategoryId: displaced.primaryCategoryId}});
    try {
      await expect(seedDemoCatalog(db)).rejects.toMatchObject({code: 'P2002'});
      expect((await db.productTranslation.findUniqueOrThrow({where: textKey})).name).toBe(manual);
      expect(await db.product.findUniqueOrThrow({where: {slug: last.slug}})).toEqual(unrelated);
      expect(await receipt(priorReceipt.id)).toEqual(priorReceipt);
    } finally {
      await db.product.delete({where: {id: unrelated.id}});
      await db.product.update({where: {id: lastId}, data: {slug: last.slug}});
      await db.productTranslation.update({where: textKey, data: {name: data.translations.en.products[first.slug].name}});
    }
  }, 60_000);
});

async function catalogIdentity() {
  const ordered = {orderBy: {id: 'asc' as const}, select: {id: true}};
  return Promise.all([
    db.category.findMany(ordered), db.product.findMany(ordered), db.productVariant.findMany(ordered),
    db.productMedia.findMany(ordered), db.attributeDefinition.findMany(ordered), db.attributeValue.findMany(ordered),
    db.collection.findMany({orderBy: {slug: 'asc'}, select: {slug: true}}),
    db.productTranslation.count(), db.categoryTranslation.count(), db.productMediaTranslation.count(),
    db.attributeDefinitionTranslation.count(), db.attributeValueTranslation.count(), db.productAttribute.count(),
    db.collectionTranslation.count(), db.collectionProduct.count(),
    db.promotion.findMany({orderBy: {slug: 'asc'}}), db.promotionTranslation.findMany({orderBy: [{promotionSlug: 'asc'}, {locale: 'asc'}]})
  ]);
}
