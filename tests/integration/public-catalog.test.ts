import {randomUUID} from 'node:crypto';
import {createTranslator} from 'next-intl';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {parseCatalogQuery} from '@/lib/catalog-query';
import type {ProductStatus, StoreLocale} from '@/generated/prisma/client';
import en from '../../prisma/fixtures/demo/catalog.en.json';
import uk from '../../prisma/fixtures/demo/catalog.uk.json';
import enMessages from '../../messages/en.json';
import ukMessages from '../../messages/uk.json';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {temporaryDatabase} from './temporary-database';

vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({getDatabase: () => db}));
vi.mock('next-intl/server', () => ({
  setRequestLocale: () => {},
  getTranslations: ({locale}: {locale: StoreLocale}) =>
    createTranslator({locale, messages: locale === 'uk' ? ukMessages : enMessages, namespace: 'Store'})
}));
const {getCatalogDirectory, getCatalogNavigation, getCategoryTree, resolveCategoryPath, categorySubtreeIds, getPublicCategory} = await import('@/server/catalog/category-tree');
const {getPublicProductBySlug, publishedProduct} = await import('@/server/catalog/published-product');
const {priceBasket} = await import('@/server/pricing/price-basket');
const {setManualRate} = await import('@/server/pricing/exchange-rates');
const {getStoreSitemap} = await import('@/server/content/sitemap');
const {storeOrigin, storeUrl} = await import('@/lib/store-seo');
const categoryRoute = await import('@/app/[locale]/c/[...segments]/page');
const productRoute = await import('@/app/[locale]/p/[slug]/page');

const storage = temporaryDatabase(assertLocalDatabase(process.env.DATABASE_URL, 'test'));
const db = storage.db;
const copy = {en, uk};
const both = ['en', 'uk'] as const;
type Key = keyof typeof en.categories;
const keys: Key[] = ['electronics', 'audio', 'listening', 'headphones'];
const ids: Record<string, string> = {};

function segments(locale: StoreLocale, labels: Key[] = keys) {
  return labels.map(key => copy[locale].categories[key].slug);
}

async function category(key: Key, parentId: string | null, sortOrder = 0, locales: readonly StoreLocale[] = both) {
  const row = await db.category.create({data: {parentId, sortOrder, slugEn: en.categories[key].slug, slugUk: uk.categories[key].slug,
    translations: {create: locales.map(locale => ({locale, name: copy[locale].categories[key].name}))}}});
  return row.id;
}

async function product(slug: string, categoryId: string, status: ProductStatus, locales: readonly StoreLocale[], stock = 1) {
  const id = randomUUID();
  const variantId = randomUUID();
  await db.$transaction(async tx => {
    await tx.product.create({data: {id, slug, status, primaryCategoryId: categoryId, defaultVariantId: variantId,
      translations: {create: locales.map(locale => ({locale, name: copy[locale].products['arco-studio'].name,
        description: copy[locale].products['arco-studio'].description}))}}});
    await tx.productVariant.create({data: {id: variantId, productId: id, sku: 'sku-' + slug, stock, priceUsdCents: 200}});
  });
  return id;
}

beforeAll(async () => {
  await storage.migrate();
  ids.root = await category('electronics', null);
  ids.audio = await category('audio', ids.root);
  ids.listening = await category('listening', ids.audio);
  ids.headphones = await category('headphones', ids.listening, 20);
  ids.earbuds = await category('earbuds', ids.listening, 10);
  ids.radios = await category('radios', ids.listening, 20);
  ids.gaming = await category('gaming', null);
  ids.twin = await category('headphones', ids.gaming);
  ids.imaging = await category('imaging', ids.root, 5, ['en']);
  ids.cameras = await category('cameras', ids.imaging);
  ids.bilingual = await product('zero-stock', ids.headphones, 'PUBLISHED', both, 0);
  await db.productVariant.create({data: {productId: ids.bilingual, sku: 'second-option', options: {color: 'blue'}, stock: 0, priceUsdCents: 100}});
  await product('own-product', ids.audio, 'PUBLISHED', both);
  await product('en-only', ids.earbuds, 'PUBLISHED', ['en']);
  await product('uk-only', ids.earbuds, 'PUBLISHED', ['uk']);
  await product('outside', ids.twin, 'PUBLISHED', both);
  await product('camera', ids.cameras, 'PUBLISHED', both);
  const draft = await product('draft', ids.headphones, 'DRAFT', both);
  await db.productMedia.createMany({data: [
    {productId: ids.bilingual, url: '/demo/published.jpg'}, {productId: draft, url: '/demo/draft.jpg'}
  ]});
  await product('archived', ids.headphones, 'ARCHIVED', both);
  await product('untranslated', ids.headphones, 'PUBLISHED', []);
}, 30_000);
afterAll(storage.close);

describe('localized category tree and publication', () => {
  it('lists only published destinations and uses reachable localized paths for alternates', async () => {
    const at = new Date('2026-12-04T12:00:00Z');
    const section = [{anchor: 'main-copy', heading: 'Store help', body: 'Demo details.'}];
    await db.contentPage.create({data: {slug: 'faq', translations: {create: [
      {locale: 'en', title: 'FAQ', sections: section, publishedAt: at},
      {locale: 'uk', title: 'FAQ', sections: section, publishedAt: new Date(at.getTime() + 1)}
    ]}}});
    const roots = ['/', '/demo'].flatMap(path => {
      const languages = {uk: storeUrl('uk', path), en: storeUrl('en', path)};
      return Object.values(languages).map(url => ({url, alternates: {languages}}));
    });
    const faq = {en: storeOrigin + '/faq', uk: storeOrigin + '/uk/faq'};
    expect(await getStoreSitemap(db, at)).toEqual([...roots,
      {url: faq.en, alternates: {languages: {en: faq.en}}}]);
    const later = new Date(at.getTime() + 1);
    expect(await getStoreSitemap(db, later)).toEqual([...roots,
      {url: faq.uk, alternates: {languages: faq}}, {url: faq.en, alternates: {languages: faq}}]);
    await db.contentPageTranslation.updateMany({where: {pageSlug: 'faq'}, data: {publishedAt: null}});
    expect(await getStoreSitemap(db, later)).toEqual(roots);
  });

  it('keeps clean product and translated category links shareable outside the index', async () => {
    const languages = {uk: storeUrl('uk', '/p/zero-stock'), en: storeUrl('en', '/p/zero-stock')};
    expect(await productRoute.generateMetadata({params: Promise.resolve({locale: 'uk', slug: 'zero-stock'})}))
      .toMatchObject({alternates: {canonical: languages.uk, languages}, robots: {index: false, follow: true},
        openGraph: {url: languages.uk, images: [storeOrigin + '/demo/published.jpg']}});
    const categories = {uk: storeUrl('uk', '/c/' + segments('uk').map(encodeURIComponent).join('/')),
      en: storeUrl('en', '/c/' + segments('en').map(encodeURIComponent).join('/'))};
    const metadata = await categoryRoute.generateMetadata({params: Promise.resolve({locale: 'en', segments: segments('en')}),
      searchParams: Promise.resolve({sort: 'price-asc'})});
    expect(metadata).toMatchObject({alternates: {canonical: categories.en, languages: categories}, robots: {index: false}});
    expect(metadata.description).toContain(en.categories.headphones.name);
  });

  it.each(both)('preserves clean metadata for encoded paths with repeated filters in %s', async locale => {
    const repeated = {'attr.finish': ['blue', 'black'], page: '2', q: 'absent'};
    const params = {locale, segments: segments(locale).map(encodeURIComponent)};
    const filtered = await categoryRoute.generateMetadata({params: Promise.resolve(params), searchParams: Promise.resolve(repeated)});
    const plain = await categoryRoute.generateMetadata({params: Promise.resolve({locale, segments: segments(locale)})});
    expect(filtered).toEqual(plain);
    const canonical = storeUrl(locale, '/c/' + params.segments.join('/'));
    expect(filtered).toMatchObject({alternates: {canonical}, robots: {index: false}});
  });

  it.each(both)('links the directory to reachable departments and localized products in %s', async locale => {
    const directory = await getCatalogDirectory(db, locale);
    const rootPath = '/c/' + encodeURIComponent(segments(locale, ['electronics'])[0]);
    const root = directory.categories.find(category => category.href === rootPath)!;
    expect(root.name).toBe(copy[locale].categories.electronics.name);
    expect(root.children.map(child => child.name)).toContain(copy[locale].categories.audio.name);
    expect(root.children.some(child => child.name === copy[locale].categories.imaging.name)).toBe(locale === 'en');
    for (const item of directory.categories.flatMap(category => [category, ...category.children])) {
      const path = item.href.slice(3).split('/').map(decodeURIComponent);
      expect(await getPublicCategory(db, locale, path)).toMatchObject({name: item.name});
    }
    expect(directory).toMatchObject({defaultImage: null, hasProducts: true});
    for (const product of directory.categories.flatMap(category => category.products)) {
      expect(await getPublicProductBySlug(db, locale, product.href.slice(3))).toMatchObject({name: product.name});
    }
  });

  it('uses a photo from the first three localized products only when available', async () => {
    const product = await db.product.findUniqueOrThrow({where: {slug: 'en-only'}});
    const image = await db.productMedia.create({data: {productId: product.id, url: '/demo/english.jpg'}});
    try {
      expect((await getCatalogDirectory(db, 'en')).defaultImage).toBe(image.url);
      expect((await getCatalogDirectory(db, 'uk')).defaultImage).toBeNull();
    } finally {
      await db.productMedia.delete({where: {id: image.id}});
    }
  });

  it.each(both)('shows the same deep links and subtree totals on home, in the dialog and on the category route in %s', async locale => {
    const {categories} = await getCatalogDirectory(db, locale);
    expect(await getCatalogNavigation(db, locale)).toEqual(categories);
    const pending = [...categories];
    for (const branch of pending) {
      const path = branch.href.slice(3).split('/').map(decodeURIComponent);
      const category = await getPublicCategory(db, locale, path);
      expect(category).toMatchObject({name: branch.name, productCount: branch.productCount});
      expect(category?.children.map(child => child.href)).toEqual(branch.children.map(child => child.href));
      expect(branch.products.length).toBe(Math.min(3, branch.productCount));
      expect(new Set(branch.products.map(item => item.href)).size).toBe(branch.products.length);
      expect(branch.products.every(item => item.name.length > 0)).toBe(true);
      pending.push(...branch.children);
    }
    const leaf = pending.find(node => node.href === '/c/' + segments(locale).map(encodeURIComponent).join('/'));
    const root = await getPublicCategory(db, locale, segments(locale, ['electronics']), parseCatalogQuery({}));
    expect(root?.children.find(child => child.id === ids.audio)?.image).toBe('/demo/published.jpg');
    const listening = await getPublicCategory(db, locale, segments(locale, ['electronics', 'audio', 'listening']), parseCatalogQuery({}));
    expect(listening?.children.find(child => child.id === ids.radios)?.image).toBeNull();
    expect(leaf?.productCount).toBe(1);
    expect(leaf?.products.map(item => item.href)).toEqual(['/p/zero-stock']);
    const audio = pending.find(node => node.href === '/c/' + segments(locale, ['electronics', 'audio']).map(encodeURIComponent).join('/'));
    expect(audio?.products.map(item => item.href)).toEqual(['/p/own-product', '/p/' + locale + '-only', '/p/zero-stock']);
    expect(pending.some(node => node.productCount === 0)).toBe(true);
  });

  it('returns a usable empty directory in both locales on a freshly migrated database', async () => {
    const empty = temporaryDatabase(assertLocalDatabase(process.env.DATABASE_URL, 'test'));
    try {
      await empty.migrate();
      for (const locale of both) expect(await getCatalogDirectory(empty.db, locale)).toEqual({categories: [], defaultImage: null, hasProducts: false, readAt: expect.any(Number)});
    } finally {
      await empty.close();
    }
  });

  it.each(both)('resolves each segment under its parent, with localized ancestors and stable sibling order in %s', async locale => {
    const path = segments(locale);
    const page = await getPublicCategory(db, locale, path);
    expect(page).toMatchObject({id: ids.headphones, name: copy[locale].categories.headphones.name,
      productCount: 1, children: [], ancestors: keys.slice(0, -1).map((key, index) => ({
        name: copy[locale].categories[key].name, href: '/c/' + path.slice(0, index + 1).map(encodeURIComponent).join('/')
      }))});
    expect(page?.alternateHref).toBe('/c/' + segments(locale === 'en' ? 'uk' : 'en').map(encodeURIComponent).join('/'));
    const parent = await getPublicCategory(db, locale, path.slice(0, -1));
    expect(parent?.children.map(row => row.id)).toEqual([ids.earbuds, ...[ids.headphones, ids.radios].sort()]);
    expect(parent?.children.find(row => row.id === ids.headphones)?.href).toBe('/c/' + path.map(encodeURIComponent).join('/'));
    const twin = await getPublicCategory(db, locale, segments(locale, ['gaming', 'headphones']));
    expect(twin?.id).toBe(ids.twin);
    expect(twin?.id).not.toBe(page?.id);
    expect((await getPublicCategory(db, locale, segments(locale, ['electronics', 'audio', 'listening', 'radios'])))?.productCount).toBe(0);
  });

  it('uses the exact complete path and prunes branches with an untranslated ancestor', async () => {
    const enPath = segments('en');
    for (const bad of [[], [enPath[3]], [enPath[0], enPath[3]], [...enPath, 'missing'], [...enPath.slice(0, 2), ...segments('uk').slice(2)],
      ['.'], ['..'], ['electronics/audio'], ['electronics', ''], ['electronics', 'Audio']]) {
      expect(await getPublicCategory(db, 'en', bad)).toBeNull();
    }
    const cameraPath: Key[] = ['electronics', 'imaging', 'cameras'];
    expect((await getPublicCategory(db, 'en', segments('en', cameraPath)))?.alternateHref).toBeNull();
    expect(await getPublicCategory(db, 'uk', segments('uk', cameraPath))).toBeNull();
    const roots = await getCategoryTree(db, 'uk');
    const root = resolveCategoryPath(roots, segments('uk', ['electronics']))![0];
    expect(categorySubtreeIds(root)).not.toContain(ids.cameras);
    expect(roots.map(row => row.id)).not.toContain(ids.cameras);
    // A shared product slug has its own publication and translation independent of its category path.
    expect(await getPublicProductBySlug(db, 'uk', 'camera')).toMatchObject({slug: 'camera'});
  });

  it.each(both)('shares the exact subtree with product results and counts each published translated product once in %s', async locale => {
    const roots = await getCategoryTree(db, locale);
    const path = segments(locale, ['electronics', 'audio']);
    const node = resolveCategoryPath(roots, path)!.at(-1)!;
    const scope = categorySubtreeIds(node);
    expect(new Set(scope)).toEqual(new Set([ids.audio, ids.listening, ids.headphones, ids.earbuds, ids.radios]));
    const where = publishedProduct(locale, scope);
    const rows = await db.product.findMany({where, select: {slug: true}, orderBy: {slug: 'asc'}});
    expect(rows.map(row => row.slug)).toEqual([locale + '-only', 'own-product', 'zero-stock'].sort());
    expect((await getPublicCategory(db, locale, path))?.productCount).toBe(rows.length);
    expect(await db.product.count({where: publishedProduct(locale, [])})).toBe(0);
    expect(await db.product.count({where: publishedProduct(locale)})).toBe(5);
    const root = await getPublicCategory(db, locale, segments(locale, ['electronics']));
    expect(root?.productCount).toBe(locale === 'en' ? 4 : 3);
  });

  it('retains category and product IDs across a subtree move and refuses an indirect cycle', async () => {
    await db.category.update({where: {id: ids.listening}, data: {parentId: ids.gaming}});
    try {
      for (const locale of both) {
        const newPath = segments(locale, ['gaming', 'listening', 'headphones']);
        expect(await getPublicCategory(db, locale, segments(locale))).toBeNull();
        expect(await getPublicCategory(db, locale, newPath)).toMatchObject({id: ids.headphones, productCount: 1});
        expect((await getPublicCategory(db, locale, segments(locale, ['electronics', 'audio'])))?.productCount).toBe(1);
        expect((await getPublicCategory(db, locale, segments(locale, ['gaming'])))?.productCount).toBe(3);
      }
      await expect(db.category.update({where: {id: ids.gaming}, data: {parentId: ids.headphones}})).rejects.toThrow(/own ancestor/);
      expect(await getPublicCategory(db, 'en', segments('en', ['gaming', 'listening', 'headphones']))).toMatchObject({id: ids.headphones});
      expect(await db.product.findUniqueOrThrow({where: {id: ids.bilingual}})).toMatchObject({primaryCategoryId: ids.headphones});
    } finally {
      await db.category.update({where: {id: ids.listening}, data: {parentId: ids.audio}});
    }
  });

  it('reads new slug segments immediately and handles arbitrarily nested trees with iterative traversal', async () => {
    const chain = Array.from({length: 20}, (_, i) => ({id: randomUUID(), slug: 'level-' + i}));
    await db.category.createMany({data: chain.map((node, i) => ({
      id: node.id, slugEn: node.slug, slugUk: node.slug, parentId: i ? chain[i - 1].id : null
    }))});
    await db.categoryTranslation.createMany({data: chain.map(node => ({categoryId: node.id, locale: 'en', name: node.slug}))});
    const path = chain.map(node => node.slug);
    const root = resolveCategoryPath(await getCategoryTree(db, 'en'), path.slice(0, 1))![0];
    expect(categorySubtreeIds(root)).toEqual(chain.map(node => node.id));
    expect((await getPublicCategory(db, 'en', path))?.ancestors).toHaveLength(19);
    await db.category.update({where: {id: chain[9].id}, data: {slugEn: 'hi.fi'}});
    expect(await getPublicCategory(db, 'en', path)).toBeNull();
    path[9] = 'hi.fi';
    expect(await getPublicCategory(db, 'en', path)).toMatchObject({id: chain[19].id});
  });
});

describe('published product lookup and route boundaries', () => {
  it('serves the requested product copy under the shared slug and keeps zero-stock products visible', async () => {
    for (const locale of both) {
      const translation = copy[locale].products['arco-studio'];
      expect(await getPublicProductBySlug(db, locale, 'zero-stock')).toMatchObject({id: ids.bilingual, slug: 'zero-stock',
        name: translation.name, description: translation.description, alternateHref: '/p/zero-stock'});
      for (const slug of ['draft', 'archived', 'untranslated', 'missing', 'UPPERCASE', 'bad/slug']) {
        expect(await getPublicProductBySlug(db, locale, slug)).toBeNull();
      }
      expect(await getPublicProductBySlug(db, locale, locale + '-only')).toMatchObject({alternateHref: null});
      expect(await getPublicProductBySlug(db, locale, locale === 'en' ? 'uk-only' : 'en-only')).toBeNull();
    }
  });

  it('shows the default SKU at the one-unit basket price and dates the rate used for UAH', async () => {
    const variant = await db.productVariant.update({where: {sku: 'sku-zero-stock'}, data: {priceUsdCents: 199,
      markdown: {create: {basisPoints: 1250}}}});
    expect(await getPublicProductBySlug(db, 'en', 'zero-stock')).toMatchObject({
      price: {currency: 'USD', minor: '174'}, rateRecordedAt: null
    });
    expect(await getPublicProductBySlug(db, 'uk', 'zero-stock')).toMatchObject({price: null, rateRecordedAt: null});
    const first = await setManualRate(db, '39.375');
    for (const locale of both) {
      const basket = await priceBasket(db, {locale, lines: [{variantId: variant.id, quantity: 1}]});
      expect(await getPublicProductBySlug(db, locale, 'zero-stock')).toMatchObject({
        price: basket.total, rateRecordedAt: locale === 'uk' ? first.recordedAt : null
      });
    }
    const second = await setManualRate(db, '40');
    expect(await getPublicProductBySlug(db, 'uk', 'zero-stock')).toMatchObject({
      price: {currency: 'UAH', minor: '6965'}, rateRecordedAt: second.recordedAt
    });
    await db.productVariant.update({where: {id: variant.id}, data: {priceUsdCents: 2_147_483_647}});
    await setManualRate(db, '999999999999');
    expect(await getPublicProductBySlug(db, 'uk', 'zero-stock')).toMatchObject({price: null, rateRecordedAt: null});
  });

  it('uses the framework 404 for missing, malformed and wrong-locale entries, including metadata requests', async () => {
    const missing = {digest: 'NEXT_HTTP_ERROR_FALLBACK;404'};
    const path = segments('uk');
    const encoded = path.map(encodeURIComponent);
    const params = Promise.resolve({locale: 'uk', segments: encoded});
    expect(await categoryRoute.generateMetadata({params}))
      .toMatchObject({title: uk.categories.headphones.name + ' | FOGHORNBAY', robots: {index: false, follow: true}});
    expect(await productRoute.generateMetadata({params: Promise.resolve({locale: 'en', slug: 'en-only'})}))
      .toMatchObject({title: en.products['arco-studio'].name + ' | FOGHORNBAY',
        alternates: {languages: {en: storeOrigin + '/p/en-only'}}});
    for (const invalid of [[], segments('en'), [...encoded.slice(0, 3), '%2F'], encoded.map(encodeURIComponent), ['%bad']]) {
      const request = {params: Promise.resolve({locale: 'uk', segments: invalid})};
      await expect(categoryRoute.default(request)).rejects.toMatchObject(missing);
      await expect(categoryRoute.generateMetadata(request)).rejects.toMatchObject(missing);
    }
    for (const request of [{locale: 'uk', slug: 'en-only'}, {locale: 'en', slug: 'draft'}, {locale: 'fr', slug: 'zero-stock'}]) {
      await expect(productRoute.default({params: Promise.resolve(request)})).rejects.toMatchObject(missing);
    }
  });
});
