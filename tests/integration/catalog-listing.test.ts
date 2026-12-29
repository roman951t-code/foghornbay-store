import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import type {ProductStatus, StoreLocale} from '@/generated/prisma/client';
import {parseCatalogQuery, type CatalogParams} from '@/lib/catalog-query';
import {parseWishlistSelection, savedBatchSize, wishlistSelections} from '@/lib/wishlist-pages';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {temporaryDatabase} from './temporary-database';

vi.mock('server-only', () => ({}));
const {getCatalogListing, getPublicCategory, getCatalogNavigation} = await import('@/server/catalog/category-tree');
const {setManualRate} = await import('@/server/pricing/exchange-rates');
const {changeCartLine, getAccountCart} = await import('@/server/cart/card-items');
const {getPublicProductBySlug} = await import('@/server/catalog/published-product');
const {getSearchSuggestions} = await import('@/server/catalog/search');
const {getSharedWishlist, getWishlistPage, updateWishlist} = await import('@/server/wishlist/items');
const storage = temporaryDatabase(assertLocalDatabase(process.env.DATABASE_URL, 'test'));
const db = storage.db;
const locales: StoreLocale[] = ['en', 'uk'];
const createdAt = new Date('2025-02-04T12:00:00Z');

async function category(slug: string, parentId: string | null, translated = locales) {
  return db.category.create({data: {slugUk: slug, slugEn: slug, parentId,
    translations: {create: translated.map(locale => ({locale, name: slug}))}}});
}

async function product(slug: string, primaryCategoryId: string, price: number, stock: number,
  translated = locales, status: ProductStatus = 'PUBLISHED') {
  const id = randomUUID();
  const variant = randomUUID();
  await db.$transaction(async tx => {
    await tx.product.create({data: {id, slug, status, primaryCategoryId, createdAt, defaultVariantId: variant,
      translations: {create: translated.map(locale => ({locale, name: locale + ' ' + slug, description: slug}))}}});
    await tx.productVariant.create({data: {id: variant, productId: id, sku: slug, priceUsdCents: price, stock}});
  });
  return id;
}

async function facet(attribute: string, values: Record<string, string[]>) {
  const definition = await db.attributeDefinition.create({data: {code: attribute,
    translations: {create: locales.map(locale => ({locale, name: locale + ' ' + attribute}))}}});
  for (const [code, products] of Object.entries(values)) {
    await db.attributeValue.create({data: {code, attributeId: definition.id,
      translations: {create: locales.map(locale => ({locale, label: locale + ' ' + code}))},
      assignments: {create: products.map(productId => ({productId}))}}});
  }
}

beforeAll(async () => {
  await storage.migrate();
  const root = await category('electronics', null);
  const leaf = await category('audio', root.id);
  const other = await category('other', null);
  const enBranch = await category('untranslated-branch', root.id, ['en']);
  const a = await product('alpha', leaf.id, 199, 0);
  await db.productVariant.update({where: {sku: 'alpha'}, data: {markdown: {create: {basisPoints: 1250}}}});
  await db.productVariant.create({data: {productId: a, sku: 'available-alpha', options: {material: 'metal', finish: 'blue'}, priceUsdCents: 450, stock: 3}});
  await db.productMedia.create({data: {productId: a, url: '/demo-catalog/arco-studio.jpg'}});
  const b = await product('bravo', leaf.id, 300, 0);
  const exclusive = await product('uk-only', root.id, 600, 2, ['uk']);
  const outside = await product('elsewhere', other.id, 300, 1);
  const hidden = await product('draft', leaf.id, 1, 1, locales, 'DRAFT');
  await product('archived', leaf.id, 1, 1, locales, 'ARCHIVED');
  await product('nested', enBranch.id, 1000, 1);
  await facet('finish', {red: [a, exclusive, hidden], blue: [b, outside]});
  await facet('material', {metal: [a, b], wood: [outside]});
  await db.collection.create({data: {slug: 'picks', translations: {create: [
    {locale: 'en', title: 'Picks', description: 'Test collection', publishedAt: createdAt}
  ]}, products: {create: [{productId: a}, {productId: hidden}]}}});
  await db.collection.create({data: {slug: 'ended', endsAt: createdAt, translations: {
    create: [{locale: 'en', title: 'Ended', description: 'Test collection', publishedAt: createdAt}]
  }, products: {create: [{productId: a}]}}});
});
afterAll(storage.close);

async function list(locale: StoreLocale, params: CatalogParams = {}) {
  return (await getCatalogListing(db, locale, parseCatalogQuery(params))).listing;
}

describe('public listing snapshot', () => {
  it('limits shared selections to unique, currently published cards in the requested language', async () => {
    const slugs = parseWishlistSelection('alpha.draft.alpha.archived.bravo.missing.uk-only');
    const page = await getSharedWishlist(db, 'en', slugs, parseCatalogQuery({}));
    expect(page.products.map(item => item.slug).sort()).toEqual(['alpha', 'bravo']);
    expect(page.products.find(item => item.slug === 'bravo')).toMatchObject({inStock: false, categoryHref: '/c/electronics/audio'});
    expect(page.products.find(item => item.slug === 'alpha')?.categoryHref).toBeUndefined();
    expect(await getSharedWishlist(db, 'uk', slugs, parseCatalogQuery({perPage: '2', page: '2'})))
      .toMatchObject({total: 3, page: 2, pages: 2, products: [expect.anything()]});
    expect(await getSharedWishlist(db, 'en', [], parseCatalogQuery({}))).toMatchObject({total: 0});
  });

  it('widens Find similar to the parent only when the localized subcategory has no stock', async () => {
    const where = {sku: 'available-alpha'};
    const bravoCard = async (locale: StoreLocale) => (await list(locale, {q: 'bravo'})).products[0];
    expect((await bravoCard('uk')).categoryHref).toBe('/c/electronics/audio');
    await db.productVariant.update({where, data: {stock: 0}});
    try {
      for (const locale of locales) {
        const detail = await getPublicProductBySlug(db, locale, 'bravo');
        expect(detail?.breadcrumbs.at(-1)?.href).toBe('/c/electronics/audio');
        expect(detail?.similarCategoryHref).toBe('/c/electronics');
        expect((await bravoCard(locale)).categoryHref).toBe(detail?.similarCategoryHref);
        const parent = await getPublicCategory(db, locale, ['electronics'], parseCatalogQuery({inStock: '1'}));
        expect(parent?.listing?.products.map(card => card.slug)).toEqual([locale === 'uk' ? 'uk-only' : 'nested']);
      }
    } finally {
      await db.productVariant.update({where, data: {stock: 3}});
    }
    expect((await bravoCard('en')).categoryHref).toBe('/c/electronics/audio');
  });

  it('skips empty ancestors and stops at the closest stocked category or the catalog', async () => {
    const where = {slug: 'bravo'};
    const {primaryCategoryId} = await db.product.findUniqueOrThrow({where});
    const branch = await category('listening', primaryCategoryId);
    const leaf = await category('headphones', branch.id);
    async function check(target: string | undefined) {
      for (const locale of locales) {
        const detail = await getPublicProductBySlug(db, locale, 'bravo');
        const card = (await list(locale, {q: 'bravo', inStock: 'out'})).products[0];
        expect(detail?.breadcrumbs.at(-1)?.href).toMatch(/\/listening\/headphones$/);
        expect(detail?.similarCategoryHref).toBe(target);
        expect(card.categoryHref).toBe(target);
      }
    }
    try {
      await db.product.update({where, data: {primaryCategoryId: leaf.id}});
      await check('/c/electronics/audio');
      await db.productVariant.update({where: {sku: 'available-alpha'}, data: {stock: 0}});
      await check('/c/electronics');
      await db.category.update({where: {id: branch.id}, data: {parentId: null}});
      await check(undefined);
    } finally {
      await db.productVariant.update({where: {sku: 'available-alpha'}, data: {stock: 3}});
      await db.product.update({where, data: {primaryCategoryId}});
      await db.category.delete({where: {id: leaf.id}});
      await db.category.delete({where: {id: branch.id}});
    }
  });

  it('keeps large shares lossless and refuses malformed or oversized selections', () => {
    const many = Array.from({length: 402}, (_, i) => 'public-product-' + i);
    const groups = wishlistSelections([...many, many[1]]);
    expect(groups.length).toBeGreaterThan(1);
    expect(groups.flatMap(parseWishlistSelection)).toEqual(many);
    for (const value of [['alpha'], 'a..b', 'a/b', 'abc?key', 'a'.repeat(1801), 'a.'.repeat(200) + 'a']) {
      expect(parseWishlistSelection(value)).toEqual([]);
    }
  });

  it('shows distinct published guest wishlist cards and separates unavailable entries by locale', async () => {
    const products = await db.product.findMany({select: {id: true, slug: true}});
    const ids = Object.fromEntries(products.map(p => [p.slug, p.id]));
    const unknown = randomUUID();
    const request = [ids.bravo, ids.draft, ids.alpha, ids.archived, ids['uk-only'], ids.bravo, unknown];
    const read = (locale: StoreLocale, ids: string[]) => getWishlistPage(db, locale, null, ids, parseCatalogQuery({sort: 'price-asc'}));
    const english = await read('en', request);
    const catalog = (await list('en')).products;
    const alpha = catalog.find(product => product.slug === 'alpha')!;
    // The wishlist sorts by the available offer even if a sold-out SKU costs less.
    expect(alpha.price).toEqual({currency: 'USD', minor: '174'});
    expect(english.cards).toEqual([
      catalog.find(product => product.slug === 'bravo'),
      {...alpha, price: {currency: 'USD', minor: '450'}}
    ]);
    expect(english.cards[0].inStock).toBe(false);
    expect(english.missing).toEqual([ids.draft, ids.archived, ids['uk-only'], unknown].sort());
    const ukrainian = await read('uk', request);
    expect(ukrainian.cards.map(product => product.name).sort()).toEqual(['uk alpha', 'uk bravo', 'uk uk-only']);
    expect(ukrainian.missing).toEqual([ids.draft, ids.archived, unknown].sort());
    expect(await read('en', [])).toMatchObject({cards: [], missing: [], slugs: []});
    await expect(read('en', Array(savedBatchSize + 1).fill(ids.alpha))).rejects.toThrow(RangeError);
  });

  it('sorts the whole wishlist by the displayed offer and paginates unavailable items after published cards', async () => {
    const products = await db.product.findMany({where: {slug: {in: ['alpha', 'bravo', 'draft']}}, select: {id: true, slug: true}});
    const ids = products.map(p => p.id);
    const read = (page: string, sort: string) => getWishlistPage(db, 'en', null, ids, parseCatalogQuery({page, sort, perPage: '1'}));
    expect(await read('1', 'price-asc')).toMatchObject({pages: 3, cards: [{slug: 'bravo'}], missing: [], slugs: ['alpha', 'bravo']});
    expect(await read('1', 'price-desc')).toMatchObject({cards: [{slug: 'alpha'}]});
    expect(await read('2', 'price-asc')).toMatchObject({cards: [{slug: 'alpha'}]});
    expect(await read('99', 'newest')).toMatchObject({page: 3, cards: [], missing: [products.find(p => p.slug === 'draft')!.id]});
  });

  it('reads only the authenticated customer’s current saved products regardless of guest IDs', async () => {
    const owner = randomUUID(), other = randomUUID();
    await db.user.createMany({data: [owner, other].map(id => ({id, email: id + '@example.test', name: 'Wishlist reader'}))});
    const alpha = await db.product.findUniqueOrThrow({where: {slug: 'alpha'}});
    const bravo = await db.product.findUniqueOrThrow({where: {slug: 'bravo'}});
    const read = (userId: string, guestId: string) => getWishlistPage(db, 'en', userId, [guestId], parseCatalogQuery({}));
    await updateWishlist(db, owner, [alpha.id], [], 'en');
    await updateWishlist(db, other, [bravo.id], [], 'en');
    expect(await read(owner, bravo.id)).toMatchObject({slugs: ['alpha'], cards: [{id: alpha.id}]});
    expect(await read(other, alpha.id)).toMatchObject({slugs: ['bravo'], cards: [{id: bravo.id}]});
    await updateWishlist(db, owner, [], [alpha.id]);
    expect(await read(owner, alpha.id)).toMatchObject({slugs: [], cards: [], missing: []});
  });

  it('saves published products once per owner, merges guest IDs, and removes only that owner’s item', async () => {
    const owner = randomUUID(), other = randomUUID();
    await db.user.createMany({data: [owner, other].map(id => ({id, email: id + '@example.test', name: 'Wishlist shopper'}))});
    const product = (slug: string) => db.product.findUniqueOrThrow({where: {slug}, select: {id: true}});
    const [alpha, bravo, draft, ukOnly] = await Promise.all(['alpha', 'bravo', 'draft', 'uk-only'].map(product));
    expect(await updateWishlist(db, owner, [draft.id, ukOnly.id], [], 'en')).toEqual([]);
    await Promise.all([owner, owner, other].map(user => updateWishlist(db, user, [alpha.id], [], 'en')));
    const merged = await updateWishlist(db, owner, [alpha.id, bravo.id, ukOnly.id, draft.id], []);
    expect(merged.sort()).toEqual([alpha.id, bravo.id, ukOnly.id].sort());
    expect(await updateWishlist(db, other, [], [])).toEqual([alpha.id]);
    await updateWishlist(db, owner, [], [alpha.id]);
    expect(await updateWishlist(db, other, [], [])).toEqual([alpha.id]);
    expect(await updateWishlist(db, owner, [], [])).not.toContain(alpha.id);
  });
  it('links only to distinct reachable categories of the suggested products', async () => {
    const category = {name: 'electronics / audio', href: '/c/electronics/audio'};
    const audio = {name: 'audio', href: category.href};
    expect(await getSearchSuggestions(db, 'en', ' ALPHA ')).toEqual({
      products: [{name: 'en alpha', href: '/p/alpha', category, image: '/demo-catalog/arco-studio.jpg'}],
      categories: [audio]
    });
    expect((await getSearchSuggestions(db, 'en', 'bravo')).products[0]).toMatchObject({image: null, category});
    const matches = await getSearchSuggestions(db, 'en', 'en');
    expect(matches.products.filter(item => item.category?.href === category.href)).toHaveLength(2);
    expect(matches.categories.map(item => item.href)).toEqual([...new Set(matches.products.map(item => item.category?.href))]);
    expect((await getSearchSuggestions(db, 'uk', 'alpha')).products[0].name).toBe('uk alpha');
    expect((await getSearchSuggestions(db, 'uk', 'nested')).products[0].category).toBeNull();
    for (const term of ['draft', 'archived', 'uk-only', '%%', 'a']) {
      expect(await getSearchSuggestions(db, 'en', term)).toEqual({products: [], categories: []});
    }
    expect(await getSearchSuggestions(db, 'en', 'audio')).toEqual({products: [], categories: []});
    expect((await getSearchSuggestions(db, 'uk', 'nested')).categories).toEqual([]);
    expect((await getSearchSuggestions(db, 'uk', 'untranslated')).categories).toEqual([]);
  });
  it('exposes per-SKU prices and stock, translated specifications, media and category links on the detail page', async () => {
    const detail = await getPublicProductBySlug(db, 'en', 'alpha');
    expect(detail).toMatchObject({
      breadcrumbs: [{name: 'electronics', href: '/c/electronics'}, {name: 'audio', href: '/c/electronics/audio'}],
      specs: [{code: 'finish', name: 'en finish', label: 'en red'}, {code: 'material', name: 'en material', label: 'en metal'}],
      variants: [
        {sku: 'alpha', stock: 0, price: {minor: '174'}, regular: {minor: '199'}},
        {sku: 'available-alpha', stock: 3, label: 'en blue · en metal', price: {minor: '450'}, regular: null}
      ]
    });
    expect(detail?.variantDimension).toBeNull();
    expect(detail?.images[0]).toMatchObject({url: '/demo-catalog/arco-studio.jpg', alt: 'en alpha'});
    expect(detail?.variants.find(v => v.id === detail.defaultVariantId)?.sku).toBe('alpha');
    const uk = await getPublicProductBySlug(db, 'uk', 'alpha');
    expect(uk?.variants.find(v => v.sku === 'available-alpha')).toMatchObject({label: 'uk blue · uk metal', price: null});
    expect(uk?.specs[0]).toMatchObject({name: 'uk finish', label: 'uk red'});
  });

  it.each(locales)('recommends only other stocked models in the same category (%s)', async locale => {
    const alpha = await getPublicProductBySlug(db, locale, 'alpha');
    expect(alpha?.related).toEqual([]);
    const bravo = await getPublicProductBySlug(db, locale, 'bravo');
    expect(bravo?.related).toMatchObject([{
      slug: 'alpha', name: locale + ' alpha', inStock: true,
      variants: [{sku: 'alpha', available: false}, {sku: 'available-alpha', available: true}]
    }]);
  });

  it('shows only matching SKU offers, ordered localized media and published cross-language ratings', async () => {
    const alpha = await db.product.findUniqueOrThrow({where: {slug: 'alpha'}});
    await db.productMedia.create({data: {productId: alpha.id, url: '/demo-catalog/alternate.jpg', sortOrder: 2,
      translations: {create: {locale: 'en', alt: 'Side view'}}}});
    for (const [index, halfSteps] of [7, 10, 2].entries()) {
      const id = randomUUID();
      const customer = await db.customer.create({data: {user: {create: {id, email: id + '@example.test', name: 'Reviewer'}}}});
      await db.review.create({data: {customerId: customer.id, productId: alpha.id,
        locale: index === 1 ? 'uk' : 'en', ratingHalfSteps: halfSteps, comment: 'Fixture review',
        status: index === 2 ? 'PENDING' : 'PUBLISHED'}});
    }
    const [card] = (await list('en', {q: 'alpha'})).products;
    expect(card).toMatchObject({rating: 4.25, reviewCount: 2, images: [
      {url: '/demo-catalog/arco-studio.jpg', alt: 'en alpha'}, {url: '/demo-catalog/alternate.jpg', alt: 'Side view'}
    ], variants: [
      {sku: 'alpha', available: false, label: null, price: {minor: '174'}, regular: {minor: '199'}},
      {sku: 'available-alpha', available: true, label: 'en blue · en metal', price: {minor: '450'}, regular: null}
    ]});
    const [filtered] = (await list('en', {q: 'alpha', inStock: '1', min: '4'})).products;
    expect(filtered.variants.map(variant => variant.sku)).toEqual(['available-alpha']);
    expect((await list('en', {q: 'bravo'})).products[0]).toMatchObject({rating: null, reviewCount: 0, inStock: false});
  });

  it('adds a published SKU once per account and keeps guest checks and failed adds free of account writes', async () => {
    const userId = randomUUID();
    await db.user.create({data: {id: userId, name: 'Card buyer', email: userId + '@example.test'}});
    const variant = await db.productVariant.findUniqueOrThrow({where: {sku: 'available-alpha'}});
    const add = (user: string | null, variantId: string, version: string) =>
      changeCartLine(db, user, 'en', {variantId, version, quantity: 'add'});
    expect(await add(null, variant.id, '0')).toBe('guest');
    for (const sku of ['alpha', 'draft', 'uk-only']) {
      const excluded = await db.productVariant.findUniqueOrThrow({where: {sku}});
      expect(await add(userId, excluded.id, '0')).toBe(sku === 'alpha' ? 'outOfStock' : 'unavailable');
    }
    expect(await db.customer.findUnique({where: {userId}})).toBeNull();
    const results = await Promise.all([add(userId, variant.id, '0'), add(userId, variant.id, '0')]);
    expect(results.sort()).toEqual(['added', 'cartChanged']);
    expect(await getAccountCart(db, userId)).toEqual({version: '1', lines: [{variantId: variant.id, quantity: 1}]});
    expect(await changeCartLine(db, userId, 'en', {variantId: variant.id, quantity: 2, version: '1'})).toBe('updated');
    expect(await add(userId, variant.id, '2')).toBe('already');
    expect(await getAccountCart(db, userId)).toEqual({version: '2', lines: [{variantId: variant.id, quantity: 2}]});
  });

  it('removes only the selected SKU for its owner, including sold-out lines, and permits adding it again', async () => {
    const owner = randomUUID(), other = randomUUID();
    await db.user.createMany({data: [owner, other].map(id => ({id, name: 'Cart buyer', email: id + '@example.test'}))});
    const item = await db.productVariant.findUniqueOrThrow({where: {sku: 'available-alpha'}});
    const sibling = await db.productVariant.findUniqueOrThrow({where: {sku: 'alpha'}});
    const edit = (user: string, variantId: string, quantity: number, version: string) =>
      changeCartLine(db, user, 'en', {variantId, quantity, version});
    expect(await getAccountCart(db, other)).toEqual({version: '0', lines: []});
    expect(await edit(other, item.id, 0, '0')).toBe('removed');
    expect(await db.customer.findUnique({where: {userId: other}})).toBeNull();
    for (const buyer of [owner, other]) expect(await edit(buyer, item.id, 1, '0')).toBe('added');
    const customer = await db.customer.findUniqueOrThrow({where: {userId: owner}});
    await db.cartLine.create({data: {customerId: customer.id, variantId: sibling.id, quantity: 2}});
    expect((await getAccountCart(db, owner)).lines.map(line => line.variantId).sort()).toEqual([item.id, sibling.id].sort());
    const removal = await Promise.all([edit(owner, sibling.id, 0, '2'), edit(owner, sibling.id, 0, '2')]);
    expect(removal.sort()).toEqual(['cartChanged', 'removed']);
    expect(await getAccountCart(db, owner)).toEqual({version: '3', lines: [{variantId: item.id, quantity: 1}]});
    expect(await edit(owner, item.id, 0, '3')).toBe('removed');
    expect(await getAccountCart(db, owner)).toEqual({version: '4', lines: []});
    expect(await getAccountCart(db, other)).toEqual({version: '1', lines: [{variantId: item.id, quantity: 1}]});
    expect(await edit(owner, item.id, 1, '4')).toBe('added');
  });

  it('provides every reachable branch and its localized links and eligible thumbnail to the dialog', async () => {
    const en = await getCatalogNavigation(db, 'en');
    const uk = await getCatalogNavigation(db, 'uk');
    const root = uk.find(node => node.href === '/c/electronics');
    expect(root).toMatchObject({image: '/demo-catalog/arco-studio.jpg', children: [
      {href: '/c/electronics/audio', name: 'audio', image: '/demo-catalog/arco-studio.jpg', children: []}
    ]});
    expect(en.find(node => node.href === '/c/electronics')?.children.map(node => node.name)).toContain('untranslated-branch');
  });

  it('applies the reachable localized subtree to rows, total and facet values', async () => {
    const result = await getPublicCategory(db, 'uk', ['electronics'], parseCatalogQuery({perPage: '1'}));
    expect(result?.listing).toMatchObject({total: 3, perPage: 1, pages: 3, facets: {inStock: 2}});
    expect(result?.productCount).toBe(result?.listing?.total);
    expect(result?.listing?.products).toHaveLength(1);
    expect(result?.listing?.facets.attributes.filter(f => f.attribute === 'finish')).toEqual([
      {attribute: 'finish', name: 'uk finish', value: 'blue', label: 'uk blue', count: 1},
      {attribute: 'finish', name: 'uk finish', value: 'red', label: 'uk red', count: 2}
    ]);
    const all = await list('en');
    expect(all.total).toBe(4);
    expect(all.products.map(p => p.slug)).not.toContain('uk-only');
  });

  it.each(['newest', 'price-asc', 'price-desc'])('puts sold-out cards last before paginating categories by %s', async sort => {
    for (const path of [['electronics'], ['electronics', 'audio']]) {
      const read = async (params: CatalogParams) =>
        (await getPublicCategory(db, 'en', path, parseCatalogQuery({sort, ...params})))!.listing!;
      const full = await read({});
      const active = full.products.slice(0, -1);
      expect(active.every(p => p.inStock)).toBe(true);
      expect(active.find(p => p.slug === 'alpha')?.variants.map(v => v.available)).toEqual([false, true]);
      expect(full.products.at(-1)).toMatchObject({slug: 'bravo', inStock: false});
      expect(full.facets.inStock).toBe(full.total - 1);
      if (sort === 'newest') expect(active.map(p => p.id)).toEqual(active.map(p => p.id).sort());
      else if (path.length === 1) {
        expect(active.map(p => p.slug)).toEqual(sort === 'price-asc' ? ['alpha', 'nested'] : ['nested', 'alpha']);
      }
      const perPage = String(active.length);
      expect((await read({perPage})).products).toEqual(active);
      expect((await read({perPage, page: '2'})).products).toEqual(full.products.slice(-1));
      expect((await read({inStock: 'out'})).products).toEqual(full.products.slice(-1));
    }
  });

  it('keeps the whole subtree count distinct from the filtered result count', async () => {
    const category = await getPublicCategory(db, 'en', ['electronics', 'audio'], parseCatalogQuery({inStock: '1'}));
    expect(category).toMatchObject({productCount: 2, listing: {total: 1, products: [{slug: 'alpha'}]}});
  });

  it('combines alternatives within a facet and intersects different attributes', async () => {
    const selection = await list('en', {'attr.finish': ['blue', 'red', 'red'], 'attr.material': 'metal'});
    expect(selection.products.map(p => p.slug).sort()).toEqual(['alpha', 'bravo']);
    expect(selection.products.find(product => product.slug === 'alpha')?.specs).toEqual([
      {code: 'finish', name: 'en finish', label: 'en red'},
      {code: 'material', name: 'en material', label: 'en metal'}
    ]);
    expect(selection.facets.attributes.find(f => f.value === 'metal')?.count).toBe(2);
    expect((await list('uk', {'attr.finish': 'missing'})).total).toBe(0);
  });

  it('retains localized choices to broaden filters, including after zero matches', async () => {
    const category = await getPublicCategory(db, 'en', ['electronics', 'audio'], parseCatalogQuery({'attr.finish': 'red'}));
    expect(category?.listing?.attributeOptions.map(option => option.value).sort()).toEqual(['blue', 'metal', 'red']);
    expect(category?.listing?.facets.attributes.map(facet => facet.value).sort()).toEqual(['metal', 'red']);
    const empty = await list('en', {collection: 'picks', max: '0'});
    expect(empty.total).toBe(0);
    expect(empty.attributeOptions).toEqual([
      {attribute: 'finish', name: 'en finish', value: 'red', label: 'en red'},
      {attribute: 'material', name: 'en material', value: 'metal', label: 'en metal'}
    ]);
    expect((await list('uk', {collection: 'picks'})).attributeOptions).toEqual([]);
    expect((await list('en', {q: 'outside-missing'})).attributeOptions).toEqual([]);
  });

  it('keeps the price slider ceiling when price filters exclude the whole collection', async () => {
    const scope = {collection: 'picks'};
    const original = await list('en', scope);
    expect(original.priceCeilingMinor).toBe('450');
    const empty = await list('en', {...scope, max: '0'});
    expect(empty).toMatchObject({total: 0, priceCeilingMinor: original.priceCeilingMinor, facets: {max: null}});
    expect((await list('uk', scope)).priceCeilingMinor).toBeNull();
  });

  it('excludes mixed-stock products from sold-out results and keeps legacy stock URLs', async () => {
    const soldOut = await list('en', {inStock: 'out'});
    expect(soldOut.total).toBeGreaterThan(0);
    expect(soldOut.products.every(product => !product.inStock && product.slug !== 'alpha')).toBe(true);
    expect((await list('en', {inStock: '0'})).total).toBe((await list('en')).total);
  });

  it('uses an eligible SKU for both price bounds and stock, including one-unit markdown rounding', async () => {
    const discounted = await list('en', {min: '1.74', max: '1.74'});
    expect(discounted.products).toMatchObject([{slug: 'alpha', price: {currency: 'USD', minor: '174'}, inStock: false}]);
    expect((await list('en', {max: '1.74', inStock: '1'})).total).toBe(0);
    const available = await list('en', {inStock: 'true', min: '4.50', max: '4.50'});
    expect(available.products).toMatchObject([{slug: 'alpha', inStock: true, price: {minor: '450'}}]);
    expect(available.facets).toMatchObject({inStock: 1, min: {minor: '450'}, max: {minor: '450'}});
  });

  it('keeps unavailable UAH prices unpriced and binds inclusive bounds to the current FX version', async () => {
    expect((await list('uk')).priceCeilingMinor).toBeNull();
    expect((await list('uk')).products.every(p => p.price === null)).toBe(true);
    expect((await list('uk', {min: '0'})).total).toBe(0);
    const fx = await setManualRate(db, '39.375');
    // 199 USD cents -> 7836 UAH cents, less a rounded 980-cent markdown.
    const range = await list('uk', {min: '68.56', max: '68.56'});
    expect(range).toMatchObject({fxVersion: fx.version, currency: 'UAH', products: [{slug: 'alpha', price: {minor: '6856'}}]});
    await setManualRate(db, '40');
    expect((await list('uk', {min: '68.56', max: '68.56'})).total).toBe(0);
    expect((await list('uk', {min: '69.65', max: '69.65'})).total).toBe(1);
  });

  it('offers the same public collections on all category grids, independent of their products', async () => {
    const query = parseCatalogQuery({});
    const catalog = await getCatalogListing(db, 'en', query);
    expect(catalog.collections.map(item => item.slug)).toEqual(['picks']);
    for (const path of [['electronics'], ['electronics', 'audio'], ['other']]) {
      const category = await getPublicCategory(db, 'en', path, query);
      expect(category?.collections).toEqual(catalog.collections);
    }
    expect((await getPublicCategory(db, 'uk', ['electronics'], query))?.collections).toEqual([]);
  });

  it('searches localized literal text and honors collection publication and active dates', async () => {
    expect((await list('en', {q: ' EN AlPhA '})).products.map(p => p.slug)).toEqual(['alpha']);
    expect((await list('en', {q: '%'})).total).toBe(0);
    expect((await list('en', {collection: 'picks'})).products.map(p => p.slug)).toEqual(['alpha']);
    expect((await list('uk', {collection: 'picks'})).total).toBe(0);
    expect((await list('en', {collection: 'ended'})).total).toBe(0);
  });

  it('sorts the full catalog by availability, selected order and ID before pagination', async () => {
    for (const sort of ['newest', 'price-asc', 'price-desc']) {
      const full = await list('en', {sort});
      const first = await list('en', {sort, perPage: '2'});
      const last = await list('en', {sort, page: '99999999999999', perPage: '2'});
      expect(last.page).toBe(2);
      expect([...first.products, ...last.products]).toEqual(full.products);
      expect(full.products.map(p => p.inStock)).toEqual([true, true, true, false]);
      expect(full.products.at(-1)?.slug).toBe('bravo');
      const ids = full.products.filter(p => p.inStock).map(p => p.id);
      if (sort === 'newest') expect(ids).toEqual([...ids].sort());
      if (sort === 'price-asc') expect(full.products.map(p => p.price?.minor)).toEqual(['174', '300', '1000', '300']);
      if (sort === 'price-desc') expect(full.products.map(p => p.price?.minor)).toEqual(['1000', '300', '174', '300']);
    }
  });

  it('groups a product by matching SKU availability and sorts both sold-out matches across pages', async () => {
    // The available Alpha variant costs more than the active price ceiling.
    for (const sort of ['price-asc', 'price-desc']) {
      const filters = {sort, max: '3', perPage: '2'};
      const first = await list('en', filters);
      const last = await list('en', {...filters, page: '2'});
      expect(first.facets.inStock).toBe(1);
      const cards = [...first.products, ...last.products];
      expect(cards.map(p => p.inStock)).toEqual([true, false, false]);
      expect(cards.map(p => p.slug)).toEqual(sort === 'price-asc'
        ? ['elsewhere', 'alpha', 'bravo'] : ['elsewhere', 'bravo', 'alpha']);
    }
  });

  it('bounds URL input and keeps invalid filters from broadening a listing', async () => {
    expect(parseCatalogQuery({page: '-3', perPage: '10000', q: 'a'.repeat(120)})).toMatchObject({page: 1, perPage: 50, search: 'a'.repeat(100)});
    for (const params of [{min: '-1'}, {min: '5', max: '2'}, {max: '2.001'}, {'attr.': 'red'}, {'attr.color': []}, {collection: ['picks', 'ended']},
      {promotional: ['1', '1']}, {promotional: 'invalid'}, {new: ['1', '1']}, {new: 'invalid'}]) {
      const result = await list('en', params);
      expect(result).toMatchObject({valid: false, total: 0, page: 1, pages: 0, products: [], facets: {attributes: []}});
    }
  });
});
