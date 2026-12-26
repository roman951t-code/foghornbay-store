import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {loadHostedCatalog, seedHostedCatalog} from '../../prisma/seed/hosted';
import {temporaryDatabase} from './temporary-database';
import uk from '../../scripts/intent/examples.uk.json';

vi.mock('server-only', () => ({}));
const {rankProducts, refreshIndex} = await import('@/server/catalog/intent/ranking');
const {searchByIntent} = await import('@/server/catalog/intent/search');
const {getSearchSuggestions} = await import('@/server/catalog/search');
const {setManualRate} = await import('@/server/pricing/exchange-rates');
const {data, digest} = await loadHostedCatalog();
const storage = temporaryDatabase(assertLocalDatabase(process.env.DATABASE_URL, 'test'));
const {db} = storage;

const en = {
  podcast: 'I want to record a podcast at home',
  desk: 'Light up my desk late at night',
  commute: 'Listen to music on the bus',
  books: 'Read books while traveling',
  charge: 'Charge my phone away from an outlet',
  unrelated: 'Cherry tree seedlings'
};

describe('intent search on the 84-model catalog', () => {
  beforeAll(async () => {
    await storage.migrate();
    await setManualRate(db, '40.00');
    await seedHostedCatalog(db, 'fixture', digest);
  }, 60000);
  afterAll(storage.close);

  for (const locale of ['en', 'uk'] as const) {
    const local = locale === 'en' ? en : uk;
    const other = locale === 'en' ? uk : en;
    const cases: [string, string, string[]][] = [
      ['name', data.translations[locale].products['rill-podcast'].name, ['rill-podcast']],
      ['sku', 'fb-ril-slv', ['rill-podcast']],
      ['partial', 'Nocturne', ['nocturne-lamp']],
      ['podcast', local.podcast, ['rill-podcast']],
      ['desk', local.desk, ['nocturne-lamp', 'arch-task', 'deskbeam']],
      ['commute', local.commute, ['pebble-buds', 'pulse-arc', 'hush-fold', 'dot-ceramic', 'tide-fins']],
      ['books', other.books, ['paperleaf', 'snow-page', 'ink-sleeve']],
      ['charge', other.charge, ['reserve-10', 'trail-cell', 'chalk-cell']],
      ['unrelated', local.unrelated, []]
    ];
    it.each(cases)(locale + ' compares the SQL top three for %s', async (kind, query, expected) => {
      const baseline = (await getSearchSuggestions(db, locale, query)).products.slice(0, 3).map(p => p.href.slice(3));
      const result = await searchByIntent(db, locale, query);
      const slugs = result.products.map(p => p.slug);
      const top = slugs.slice(0, 3);
      expect(new Set(slugs).size).toBe(slugs.length);
      expect(slugs.length).toBeLessThanOrEqual(6);
      for (const product of result.products) {
        expect(product.name).toBe(data.translations[locale].products[product.slug].name);
        expect(product.price?.currency).toBe(locale === 'en' ? 'USD' : 'UAH');
      }
      if (process.env.REPORT_INTENT === '1') console.info(locale, kind, baseline.join(','), '=>', top.join(','));
      if (kind === 'unrelated') {
        expect(baseline).toEqual([]);
        expect(slugs).toEqual([]);
        return;
      }
      if (kind === 'name' || kind === 'partial') expect(baseline[0]).toBe(expected[0]);
      else expect(baseline).toEqual([]);
      if (kind === 'name' || kind === 'sku') expect(slugs[0]).toBe(expected[0]);
      expect(top.some(slug => expected.includes(slug))).toBe(true);
    });
  }

  it('falls back to real keyword matches with no provider settings and never uses fixture concepts', async () => {
    const reply = await searchByIntent(db, 'en', 'Nocturne', 'cloudflare');
    expect(reply.fallback).toBe(true);
    expect(reply.products.map(p => p.slug)).toEqual(['nocturne-lamp']);
    expect(await searchByIntent(db, 'en', en.podcast, 'cloudflare')).toEqual({products: [], fallback: true});
  });

  it('moves sold-out keyboards below available matches without changing their relevance order', async () => {
    const soldOut = ['drift-compact', 'linen-keys'];
    await db.productVariant.updateMany({where: {product: {slug: {in: soldOut}}}, data: {stock: 0}});
    const {products} = await searchByIntent(db, 'en', 'keyboard');
    expect(products.filter(p => p.inStock).slice(0, 2).map(p => p.slug)).toEqual(['folio-dock', 'switchline-65']);
    expect(products.filter(p => !p.inStock).map(p => p.slug)).toEqual(soldOut);
    expect(products.slice(-2).map(p => p.slug)).toEqual(soldOut);
  });

  it('refreshes changed text and stock, excludes missing translations and removes unpublished products', async () => {
    const slug = 'rill-podcast';
    const {id: productId} = await db.product.findUniqueOrThrow({where: {slug}});
    const where = {productId_locale: {productId, locale: 'en' as const}};
    await db.productTranslation.update({where, data: {description: 'Silver cardioid capsule for audio capture'}});
    await db.productVariant.updateMany({where: {productId}, data: {stock: 0, priceUsdCents: 12345}});
    expect((await searchByIntent(db, 'en', 'silver cardioid')).products[0]).toMatchObject({slug, inStock: false,
      price: {currency: 'USD', minor: '12345'}});
    await db.productTranslation.delete({where});
    expect((await searchByIntent(db, 'en', 'FB-RIL-SLV')).products).toEqual([]);
    expect((await searchByIntent(db, 'uk', 'FB-RIL-SLV')).products[0].slug).toBe(slug);
    await db.product.update({where: {slug}, data: {status: 'DRAFT'}});
    expect((await searchByIntent(db, 'uk', 'FB-RIL-SLV')).products).toEqual([]);
  });
});

describe('offline vector boundary', () => {
  const item = {id: 'a', name: 'Blue', category: 'Hardware', description: 'studio unit', skus: ['A-1']};
  const other = {...item, id: 'b', name: 'Blue sky', skus: ['B-1']};
  const index = refreshIndex(new Map(), [item, other], 2, text => text.includes('sky') ? [1, 0] : [0, 1]);

  it('reuses unchanged public text, refreshes edits and drops withdrawals', () => {
    const encode = vi.fn(() => [1, 0]);
    const next = refreshIndex(index, [{...item, skus: ['NEW']}, {...other, description: 'changed'}], 2, encode);
    expect(encode.mock.calls).toEqual([['Blue sky\nHardware\nchanged']]);
    expect(next.get('a')).toBe(index.get('a'));
    expect(refreshIndex(next, [item], 2, encode).has('b')).toBe(false);
  });

  it('skips inference for exact names and SKUs and deduplicates lexical and vector hits', async () => {
    const encode = vi.fn(async () => [1, 0]);
    for (const term of ['blue', 'a-1']) expect((await rankProducts([other, item], term, index, 2, encode)).ids[0]).toBe('a');
    expect(encode).not.toHaveBeenCalled();
    expect((await rankProducts([item, other, other], 'studio', index, 2, encode)).ids).toEqual(['b', 'a']);
    expect((await rankProducts([item], 'unknown', index, 2, async () => [1, 0.05])).ids).toEqual([]);
  });

  it('uses keywords on missing configuration, quota refusal and unusable vectors without retry', async () => {
    const fallback = {ids: ['a'], fallback: true};
    expect(await rankProducts([item], 'studio', index, 2)).toEqual(fallback);
    for (const value of [null, {}, [0, 0], [1], [0, NaN], [Infinity, 1], ['1', 0], 'quota']) {
      const encode = vi.fn(async () => {
        if (value === 'quota') throw new Error('No remaining allowance');
        return value;
      });
      expect(await rankProducts([item], 'studio', index, 2, encode)).toEqual(fallback);
      expect(encode).toHaveBeenCalledOnce();
    }
  });

  it('aborts a stalled encoder once even when the adapter ignores cancellation', async () => {
    const encode = vi.fn<(text: string, signal: AbortSignal) => Promise<unknown>>(() => new Promise(() => {}));
    expect(await rankProducts([item], 'studio', index, 2, encode, 5)).toEqual({ids: ['a'], fallback: true});
    expect(encode).toHaveBeenCalledOnce();
    expect(encode.mock.calls[0][1].aborted).toBe(true);
  });
});
