import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {compareProducts} from '@/lib/comparison';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {seedDemoCatalog} from '../../prisma/seed/demo';
import {temporaryDatabase} from './temporary-database';

vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({getDatabase: () => db}));
vi.mock('@/server/limits/store', () => ({checkLimit: () => null}));
const storage = temporaryDatabase(assertLocalDatabase(process.env.DATABASE_URL, 'test'));
const {db} = storage;
const {GET} = await import('@/app/api/catalog/compare/route');
const {comparisonCatalog} = await import('@/server/catalog/comparison');
const {setManualRate} = await import('@/server/pricing/exchange-rates');

describe('Local product comparison', () => {
  beforeAll(async () => {
    await storage.migrate();
    await seedDemoCatalog(db, false);
  }, 60000);
  afterAll(storage.close);

  it('only accepts a locale and skips vendor calls even with real catalog embeddings', async () => {
    const get = (query: string) => GET(new Request('http://localhost/api/catalog/compare?' + query));
    for (const query of ['', 'locale=de', 'locale=uk&locale=en', 'locale=en&q=term']) {
      expect((await get(query)).status).toBe(400);
    }
    const http = vi.fn();
    vi.stubGlobal('fetch', http);
    try {
      const response = await get('locale=en');
      expect(response.headers.get('cache-control')).toContain('no-store');
      const result = await response.json();
      expect(result).toHaveLength(42);
      expect(result[0]).not.toHaveProperty('id');
      expect(result[0]).not.toHaveProperty('variants');
      expect(result[0]).not.toHaveProperty('vector');
      expect(http).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it('does not infer a price gap without a rate or when an offer is sold out', async () => {
    const [left, right] = await comparisonCatalog(db, 'uk');
    expect(left.price).toBeNull();
    expect(compareProducts(left, right).difference).toBeNull();
    await setManualRate(db, '40');
    const [a, b] = await comparisonCatalog(db, 'en');
    expect(compareProducts(a, {...b, inStock: false}).difference).toBeNull();
  });

  it.each(['en', 'uk'] as const)('matches related items in %s and compares current starting offers', async locale => {
    const products = await comparisonCatalog(db, locale);
    const find = (slug: string) => products.find(product => product.slug === slug)!;
    expect(products.every(item => item.matches && !item.matches.includes(item.slug))).toBe(true);
    expect(find('nocturne-lamp').matches).toContain('deskbeam');
    expect(find('nocturne-lamp').matches).not.toContain('tick-display');
    const a = find('kiln-65');
    const b = find('travel-duo');
    const {match, difference, rows} = compareProducts(a, b);
    expect(match).toBe('closest');
    expect(difference?.cheaper).toBe(b);
    expect(difference?.amount).toEqual(locale === 'uk' ? {currency: 'UAH', minor: '40000'} : {currency: 'USD', minor: '1000'});
    expect(rows.find(row => row.code === 'output')?.same).toBe(false);
    expect(rows.find(row => row.code === 'connection')?.same).toBe(true);
    expect(compareProducts(a, {...b, specs: []}).rows[0].values[1]).toBeUndefined();
    expect(compareProducts(a, find('deskbeam')).match).toBe('distant');
  });

  it('keeps manual comparisons after edits, excluding withdrawn and untranslated products', async () => {
    const product = await db.product.update({where: {slug: 'deskbeam'}, data: {status: 'DRAFT'}});
    await db.productTranslation.deleteMany({where: {locale: 'uk', product: {slug: 'travel-duo'}}});
    await db.productTranslation.updateMany({where: {locale: 'uk', product: {slug: 'kiln-65'}}, data: {description: 'Edited'}});
    const products = await comparisonCatalog(db, 'uk');
    expect(products.map(item => item.slug)).not.toContain(product.slug);
    expect(products.map(item => item.slug)).not.toContain('travel-duo');
    const edited = products.find(item => item.slug === 'kiln-65')!;
    expect(edited.matches).toBeNull();
    expect(compareProducts(edited, products[0]).match).toBe('unindexed');
    expect(products.flatMap(item => item.matches ?? [])).not.toContain(edited.slug);
  });
});
