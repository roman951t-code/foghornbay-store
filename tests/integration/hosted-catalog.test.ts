import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {Socket} from 'node:net';
import {TLSSocket} from 'node:tls';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {prepareOrders, verifyOrders} from '../../scripts/rehearsal/commerce';
import {readExchangeRate, setManualRate} from '@/server/pricing/exchange-rates';
import {parseCatalogQuery} from '@/lib/catalog-query';
import {storefrontExamples} from '../../prisma/seed/storefront-examples';
import {demoId, seedDemoCatalog} from '../../prisma/seed/demo';
import {loadDemoCatalog, locales, mediaUrl, validateDemoCatalog} from '../../prisma/seed/fixtures';
import {loadHostedCatalog, seedHostedCatalog, verifyGalleryFiles} from '../../prisma/seed/hosted';
import {checkCatalogIdentity, guardCatalog, operatorUrl, verifyOperatorSocket} from '../../prisma/seed/hosted-target';
import {temporaryDatabase} from './temporary-database';

vi.mock('server-only', () => ({}));
const {getSearchSuggestions} = await import('@/server/catalog/search');
const {getPublicHomeFeatures} = await import('@/server/content/public-content');
const {queryListing} = await import('@/server/catalog/listing');
const {hasQuantityOffer} = await import('@/server/pricing/quantity-offer');
const {getProductReviewPage} = await import('@/server/reviews/reviews');

const storage = temporaryDatabase(assertLocalDatabase(process.env.DATABASE_URL, 'test'));
const {db} = storage;
const {data, files, digest} = await loadHostedCatalog();
const apply = () => seedHostedCatalog(db, 'fixture', digest);

describe('hosted dataset', () => {
  it('adds models in existing categories while preserving the original catalog and media identities', async () => {
    const base = storefrontExamples(await loadDemoCatalog()).data;
    expect(base.products).toHaveLength(42);
    expect(data.products).toHaveLength(84);
    expect(data.products.flatMap(p => p.variants)).toHaveLength(133);
    expect(data.taxonomy.categories).toEqual(base.taxonomy.categories);
    expect(data.products.slice(0, 42).map((p, i) => ({...p, media: p.media.slice(0, base.products[i].media.length)}))).toEqual(base.products);
    for (const p of base.products) {
      expect(data.products.filter(row => row.category === p.category).length).toBeGreaterThan(1);
      for (const kind of p.media) {
        expect(files.find(f => f.slug === p.slug && f.kind === kind)?.url).toBe(mediaUrl(p.slug, kind));
        for (const locale of locales) expect(data.translations[locale].products[p.slug].alt[kind])
          .toBe(base.translations[locale].products[p.slug].alt[kind]);
      }
    }
    expect(files).toHaveLength(175);
    expect(files.filter(f => f.url.startsWith('/demo-catalog/'))).toHaveLength(45);
    expect([2, 3, 4].map(n => data.products.filter(p => p.media.length === n).length)).toEqual([79, 3, 2]);
    // Pin candidate contents independently of the catalog loader.
    expect(digest).toBe('9dcc0c9b02af276cbcf9a5fa6e8b45a7d91e7a12e91e453b42efcafc94461556');
    expect((await loadHostedCatalog()).digest).toBe(digest);
  });

  it('rejects wrong order, duplicate views, missing translations or empty localized alt text', () => {
    for (const locale of locales) {
      const broken = structuredClone(data);
      const copy = broken.translations[locale].products['luna-round'];
      delete copy.alt.back;
      expect(() => validateDemoCatalog(broken, 'hosted')).toThrow(/photo text/);
      copy.alt.back = '  ';
      expect(() => validateDemoCatalog(broken, 'hosted')).toThrow();
      delete broken.translations[locale].products['luna-round'];
      expect(() => validateDemoCatalog(broken, 'hosted')).toThrow();
    }
    for (const media of [['main'], ['detail', 'main'], ['main', 'side'], ['main', 'detail', 'detail']]) {
      expect(() => validateDemoCatalog({...data, products: [{...data.products[0], media}, ...data.products.slice(1)]}, 'hosted')).toThrow();
    }
  });

  it('rejects missing, reordered, identical or unreviewed photo files', async () => {
    await expect(verifyGalleryFiles(files, files.slice(1))).rejects.toThrow();
    await expect(verifyGalleryFiles(files, [...files].reverse())).rejects.toThrow(/order/);
    await expect(verifyGalleryFiles(files, [{...files[0], width: 1}, ...files.slice(1)])).rejects.toThrow(/dimensions/);
    for (const sha256 of [files[1].sha256, '0'.repeat(64)]) {
      await expect(verifyGalleryFiles(files, [{...files[0], sha256}, ...files.slice(1)])).rejects.toThrow();
    }
    const missing = [{...files[0], url: '/hosted-catalog/missing.jpg'}, ...files.slice(1)];
    await expect(verifyGalleryFiles(missing, missing)).rejects.toThrow(/ENOENT/);
  });

  it('checks the client TLS socket, trust chain and exact endpoint even behind a proxy', () => {
    const host = 'ep-example.us-east-2.aws.neon.tech';
    const plain = new Socket();
    const tls = new TLSSocket(plain);
    try {
      expect(() => verifyOperatorSocket(plain, host)).toThrow(/TLS/);
      expect(() => verifyOperatorSocket(tls, host)).toThrow(/TLS/);
      Object.defineProperties(tls, {
        authorized: {value: true},
        getPeerCertificate: {value: () => ({subjectaltname: 'DNS:' + host})}
      });
      expect(() => verifyOperatorSocket(tls, 'ep-other.us-east-2.aws.neon.tech')).toThrow(/TLS/);
      verifyOperatorSocket(tls, host);
    } finally {
      tls.destroy();
      plain.destroy();
    }
  });

  it('rejects an unverified client even when the database reports the expected identity and TLS', async () => {
    const query = vi.fn().mockResolvedValue([{name: 'store_preview', role: 'store_migrator', schema: 'public', tls: true}]);
    const tx = Object.create(db, {$queryRaw: {value: query}});
    await expect(guardCatalog(db, tx, 'preview')).rejects.toThrow(/identity/);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('requires the matching operator role, direct endpoint, TLS and explicit stage', () => {
    const target = 'postgresql://store_migrator:fixture-marker@ep-example.us-east-2.aws.neon.tech/store_preview?sslmode=verify-full';
    expect(operatorUrl(target, 'preview')).toBe(target);
    expect(() => operatorUrl(target, 'production')).toThrow();
    for (const value of [undefined, target.replace('migrator', 'runtime'), target.replace('example.', 'example-pooler.'),
      target.replace('verify-full', 'require'), target + '&host=localhost', target.replace('us-east-2', 'us-east-1')]) {
      expect(() => operatorUrl(value, 'preview')).toThrow();
    }
    const identity = {name: 'store_preview', role: 'store_migrator', schema: 'public', tls: true};
    checkCatalogIdentity(identity, 'preview');
    checkCatalogIdentity({...identity, name: 'store_production'}, 'production');
    for (const patch of [{name: 'store_production'}, {schema: 'other'}, {tls: false}, {role: 'store_runtime'}]) {
      expect(() => checkCatalogIdentity({...identity, ...patch}, 'preview')).toThrow();
    }
    expect(() => checkCatalogIdentity(identity, 'fixture')).toThrow();
    for (const args of [[], ['fixture', digest], ['preview', 'short'], ['production', digest], ['preview', digest, 'extra']]) {
      const result = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/operations/catalog.ts', 'provision', ...args],
        {env: {NODE_ENV: 'test', CATALOG_OPERATOR_URL: target}, encoding: 'utf8'});
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Only offline catalog review is available.');
      expect(result.stderr).not.toContain('fixture-marker');
    }
  });
});

describe('isolated hosted provisioning', () => {
  beforeAll(async () => {
    await storage.migrate();
    await seedDemoCatalog(db);
  }, 60_000);
  afterAll(storage.close);

  it('stops a changed manifest or wrong database before altering the 42-model baseline', async () => {
    await expect(seedHostedCatalog(db, 'fixture', '0'.repeat(64))).rejects.toThrow(/approval/);
    await expect(seedHostedCatalog(db, 'production', digest)).rejects.toThrow(/identity/);
    await expect(apply()).rejects.toThrow(/manual exchange rate/);
    expect(await db.product.count()).toBe(42);
  });

  it('expands and replays around two purchases, a price edit, manual FX and saved SKU references', async () => {
    await setManualRate(db, '40.00');
    const orders = await prepareOrders(db);
    const userId = randomUUID();
    const customer = await db.customer.create({data: {user: {create: {id: userId, name: 'Catalog fixture', email: userId + '@example.test'}},
      cart: {create: {}}, wishlist: {create: {productId: orders.survivor.order.items[0].productId}}}});
    const line = await db.cartLine.create({data: {customerId: customer.id, quantity: 1, variantId: orders.initial.id}});
    const rate = await setManualRate(db, '41.25');
    const snapshot = () => db.productVariant.findMany({orderBy: {id: 'asc'}, select: {id: true, sku: true, stock: true, priceUsdCents: true}});
    const baseline = await snapshot();
    expect(await apply()).toMatchObject({products: 84, photos: 175, variants: 133});
    expect((await snapshot()).filter(v => baseline.some(b => b.id === v.id))).toEqual(baseline);
    await db.productVariant.update({where: {sku: 'FB-LNR-LONG'}, data: {stock: 3, priceUsdCents: 17699}});
    const changed = await snapshot();
    await apply();
    expect(await snapshot()).toEqual(changed);
    expect(await readExchangeRate(db)).toEqual(rate);
    expect(await db.cartLine.findUniqueOrThrow({where: {id: line.id}})).toEqual(line);
    expect(await db.wishlistItem.count({where: {customerId: customer.id}})).toBe(1);
    await verifyOrders(db, orders);
    const media = await db.productMedia.findMany({include: {translations: true}});
    expect(media).toHaveLength(175);
    for (const {slug, kind, url} of files) {
      const item = media.find(row => row.id === demoId('media', slug, kind))!;
      expect(item).toMatchObject({url, productId: demoId('product', slug), sortOrder: ['main', 'detail', 'side', 'back'].indexOf(kind)});
      for (const locale of locales) expect(item.translations).toContainEqual(expect.objectContaining({
        locale, alt: data.translations[locale].products[slug].alt[kind]
      }));
    }
  }, 60_000);

  it.each(locales)('keeps %s discovery, availability and page boundaries intact', async locale => {
    const newest = await db.product.findMany({where: {status: 'PUBLISHED'}, take: 8,
      orderBy: [{createdAt: 'desc'}, {id: 'asc'}], select: {slug: true}});
    const arrivals = await queryListing(db, locale, parseCatalogQuery({new: '1'}));
    expect(arrivals.total).toBe(8);
    expect(arrivals.products.every(p => p.isNew)).toBe(true);
    expect(arrivals.products.map(p => p.slug)).toEqual(newest.map(p => p.slug));
    const stocked = await queryListing(db, locale, parseCatalogQuery({new: '1', inStock: '1'}));
    expect(stocked.products.map(p => p.slug)).toEqual(arrivals.products.filter(p => p.inStock).map(p => p.slug));
    const suggestions = await getSearchSuggestions(db, locale, 'luna round');
    expect(suggestions.products[0]).toMatchObject({href: '/p/luna-round', image: '/hosted-catalog/luna-round.jpg'});
    expect(decodeURIComponent(suggestions.categories[0].href)).toContain(data.translations[locale].categories.wearables.slug);
    for (const sort of ['newest', 'price-desc', 'price-asc']) {
      const result = [];
      for (let page = 1; page <= 5; page++) {
        const listing = await queryListing(db, locale, parseCatalogQuery({sort, page: String(page), perPage: '20'}), {soldOutLast: true});
        expect(listing.total).toBe(84);
        result.push(...listing.products);
      }
      expect(new Set(result.map(p => p.slug)).size).toBe(84);
      expect(result.filter(p => p.isNew).map(p => p.slug).sort()).toEqual(newest.map(p => p.slug).sort());
      const second = await queryListing(db, locale, parseCatalogQuery({new: '1', sort, page: '2', perPage: '4'}), {soldOutLast: true});
      expect(second).toMatchObject({total: 8, pages: 2, page: 2});
      expect(second.products.map(p => p.slug)).toEqual(result.filter(p => p.isNew).slice(4).map(p => p.slug));
      expect(result.some(p => p.variants.some(v => v.regular && v.quantityPrice))).toBe(false);
      expect(result.filter(p => p.variants.some(v => v.quantityPrice)).map(p => p.slug).sort()).toEqual(
        data.products.filter((p, i) => (i + 1) % 7 === 0 && (i + 1) % 3 !== 0 && p.variants.some(v => v.initialStock >= 2))
          .map(p => p.slug).sort());
      const unavailable = data.products.filter((_, i) => (i + 1) % 5 === 0).map(p => p.slug);
      expect(result.slice(-16).map(p => p.slug).sort()).toEqual(unavailable.sort());
      expect(result.filter(p => p.inStock)).toHaveLength(68);
    }
    const filtered = await queryListing(db, locale, parseCatalogQuery({'attr.display': '3-5-in'}));
    expect(filtered.products.map(p => p.slug)).toEqual(['terra-play']);
    const highlights = vi.fn();
    const home = await getPublicHomeFeatures(db, locale, new Date('2026-12-16'), highlights);
    expect(highlights).toHaveBeenCalledExactlyOnceWith({promotions: home.promotions, promotional: home.promotional});
    expect(home.rails.length).toBeGreaterThan(0);
    expect(home.rails.map(rail => rail.slug)).not.toContain('demo-game-night');
    expect(new Set(home.promotional.map(p => p.slug)).size).toBeGreaterThanOrEqual(9);
    expect(home.promotional.every(p => p.inStock)).toBe(true);
    for (const rail of home.rails) expect(rail.products.every(p => p.inStock)).toBe(true);
  });

  it('keeps fixture positions stable across both languages, SKU choices and repeat provisioning', async () => {
    await setManualRate(db, '41.25');
    await apply();
    const rows = await db.product.findMany({include: {variants: {include: {markdown: true}}, reviews: true}});
    const models = new Map(rows.map(p => [p.slug, p]));
    for (const [i, product] of data.products.entries()) {
      const row = models.get(product.slug)!;
      expect(hasQuantityOffer(product.slug), product.slug).toBe((i + 1) % 7 === 0);
      expect(row.variants.every(v => !v.stock), product.slug).toBe((i + 1) % 5 === 0);
      const discount = i % 3 === 2 ? [500, 1000, 1500][Math.floor(i / 3) % 3] : null;
      for (const v of row.variants) expect(v.markdown?.basisPoints ?? null, v.sku).toBe(discount);
      expect(row.reviews, product.slug).toHaveLength(i % 3 === 1 ? 1 : 0);
    }
    const hub = models.get('dockline-seven')!;
    const review = hub.reviews[0];
    expect(review.comment).toMatch(/^Demo review\./);
    for (const locale of locales) {
      const summary = await getProductReviewPage(db, hub.id, locale, 1);
      const cards = await queryListing(db, locale, parseCatalogQuery({}), {productIds: [hub.id]});
      expect(summary).toMatchObject({count: 1, average: review.ratingHalfSteps / 2});
      expect(cards.products[0]).toMatchObject({reviewCount: 1, rating: summary.average});
    }
    const owner = await db.customer.findUniqueOrThrow({where: {id: review.customerId}, include: {
      user: {select: {email: true, phoneNumber: true, accounts: true, sessions: true}}
    }});
    expect(owner.user).toMatchObject({phoneNumber: null, accounts: [], sessions: []});
    expect(owner.user!.email).not.toContain('@');
    const variantId = models.get('ember-driver')!.variants[0].id;
    await db.variantMarkdown.update({where: {variantId}, data: {basisPoints: 850}});
    await db.review.update({where: {id: review.id}, data: {status: 'HIDDEN'}});
    await apply();
    expect((await db.variantMarkdown.findUniqueOrThrow({where: {variantId}})).basisPoints).toBe(850);
    expect((await getProductReviewPage(db, hub.id, 'en', 1)).count).toBe(0);
    expect(await db.review.count()).toBe(28);
    await db.review.delete({where: {id: review.id}});
    await db.variantMarkdown.delete({where: {variantId}});
    await apply();
    expect(await db.review.findUnique({where: {id: review.id}})).toBeNull();
    expect(await db.variantMarkdown.findUnique({where: {variantId}})).toBeNull();
  }, 60_000);

  it('adopts the previous initial stock only on request and rolls back the entire change on a conflict', async () => {
    await setManualRate(db, '41.25');
    await apply();
    const {examples} = await loadHostedCatalog();
    const original = examples.inventory.map(({sku, before}) => ({sku, stock: before}));
    const last = original.at(-1)!;
    for (const {sku, stock} of original) await db.productVariant.update({where: {sku}, data: {stock}});
    const read = () => db.productVariant.findMany({where: {sku: {in: original.map(v => v.sku)}},
      select: {sku: true, stock: true}, orderBy: {sku: 'asc'}});
    const adopt = () => seedHostedCatalog(db, 'fixture', digest, true);
    await apply();
    expect(await read()).toEqual(expect.arrayContaining(original));
    await db.productVariant.update({where: {sku: last.sku}, data: {stock: last.stock + 1}});
    const edited = await read();
    await expect(adopt()).rejects.toThrow(/original demo stock/);
    expect(await read()).toEqual(edited);
    await db.productVariant.update({where: {sku: last.sku}, data: {stock: last.stock}});
    await adopt();
    const adopted = await read();
    expect(adopted).toEqual(expect.arrayContaining(examples.inventory.map(({sku, after}) => ({sku, stock: after}))));
    await expect(adopt()).rejects.toThrow(/original demo stock/);
    expect(await read()).toEqual(adopted);
  }, 60_000);

  it('rolls back updates if an operator has withdrawn a model', async () => {
    await db.product.update({where: {slug: 'luna-round'}, data: {status: 'DRAFT'}});
    const id = demoId('product', 'pulse-arc');
    await db.productTranslation.update({where: {productId_locale: {productId: id, locale: 'en'}}, data: {name: 'Edited'}});
    await expect(apply()).rejects.toThrow(/publication/);
    expect(await db.product.count({where: {status: 'PUBLISHED'}})).toBe(83);
    expect((await db.productTranslation.findUniqueOrThrow({where: {productId_locale: {productId: id, locale: 'en'}}})).name).toBe('Edited');
  }, 30_000);
});
