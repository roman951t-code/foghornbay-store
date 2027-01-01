import {afterAll, beforeAll, expect, it, vi} from 'vitest';
import {previewOrigin, productionOrigin} from '@/env/origins';
import {seedInformationPages} from '../../prisma/seed/information-pages';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {coverage, worksheet} from '../../scripts/operations/indexing';
import {temporaryDatabase} from './temporary-database';

vi.mock('server-only', () => ({}));
const storage = temporaryDatabase(assertLocalDatabase(process.env.DATABASE_URL, 'test'));
const {db} = storage;
const launch = '2024-06-01T00:00:00Z';
const first = '2024-06-03T00:00:00Z';
const second = '2024-06-06T00:00:00Z';
const observation = {
  ...worksheet(), property: 'example.test', release: 'a'.repeat(40), launchedAt: launch, observedAt: first
};
const indexed = {path: '/', finding: 'INDEXED', canonical: 'SELF', crawledAt: '2024-06-02T00:00:00Z'};

beforeAll(async () => {
  await storage.migrate();
  await db.$transaction(tx => seedInformationPages(tx));
}, 30_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await storage.close();
});

it('matches the real bilingual sitemap, withholds a single translation and never infers Google results', async () => {
  vi.stubEnv('NEXT_PUBLIC_APP_URL', productionOrigin);
  const {getStoreSitemap} = await import('@/server/content/sitemap');
  const locations = async () => (await getStoreSitemap(db, new Date('2026-12-17T00:00:00Z'))).map(row => row.url);
  const sitemap = await locations();
  const full = coverage({...observation, sitemap});
  expect(full.sitemap).toEqual({expected: 22, missing: [], unexpected: 0, duplicates: 0});
  expect(full.summary.filter(group => group.eligible)).toMatchObject([
    {locale: 'uk', total: 11, unchecked: 11}, {locale: 'en', total: 11, unchecked: 11}
  ]);
  expect(full.rows.filter(row => !row.eligible)).toHaveLength(8);
  expect(full.rows.every(row => row.status === 'NOT_CHECKED')).toBe(true);
  await db.contentPageTranslation.update({where: {pageSlug_locale: {pageSlug: 'faq', locale: 'uk'}},
    data: {publishedAt: null}});
  const changed = await locations();
  expect(coverage({...observation, sitemap: changed}).sitemap.missing).toEqual(['/uk/faq']);
  const reduced = coverage({...observation, withdrawn: ['/uk/faq'], sitemap: changed});
  expect(reduced.sitemap).toEqual({expected: 21, missing: [], unexpected: 0, duplicates: 0});
  expect(reduced.rows.find(row => row.path === '/faq')?.eligible).toBe(true);
  expect(coverage({...observation, withdrawn: ['/uk/faq'], sitemap}).sitemap.unexpected).toBe(1);
});

it('counts sitemap contamination without returning raw locations, query values or unknown inputs', () => {
  const unexpected = [previewOrigin + '/', productionOrigin + '/catalog', productionOrigin + '/faq?q=private-example',
    productionOrigin + '/en/faq', productionOrigin + '/uk/'];
  const result = coverage({...observation, sitemap: [productionOrigin + '/', productionOrigin + '/', ...unexpected]});
  expect(result.sitemap).toMatchObject({unexpected: 5, duplicates: 1});
  expect(result.sitemap.missing).toHaveLength(21);
  expect(JSON.stringify(result)).not.toContain('private-example');
});

it('distinguishes old coverage, publication problems, locale duplicates and unseen controls', () => {
  const inspections = [indexed,
    {...indexed, path: '/uk', finding: 'DUPLICATE', canonical: 'OTHER_LOCALE'},
    {...indexed, path: '/faq', finding: 'NOINDEX', canonical: 'UNKNOWN'},
    {...indexed, path: '/uk/faq', finding: 'DISCOVERED', canonical: 'UNKNOWN', crawledAt: null},
    {...indexed, path: '/catalog', crawledAt: '2024-05-31T00:00:00Z'},
    {...indexed, path: '/uk/p/deskbeam'},
    {...indexed, path: '/p/deskbeam', finding: 'NOINDEX', canonical: 'UNKNOWN'},
    {...indexed, path: '/en/faq', finding: 'REDIRECT', canonical: 'OTHER'},
    {...indexed, path: '/demo', finding: 'CRAWLED_NOT_INDEXED', canonical: 'UNKNOWN'}];
  const {rows} = coverage({...observation, inspections});
  const row = (path: string) => rows.find(item => item.path === path);
  expect(row('/')).toMatchObject({status: 'INDEXED', issues: []});
  expect(row('/uk')).toMatchObject({status: 'EXCLUDED', issues: ['UNEXPECTED_EXCLUSION', 'LANGUAGE_DUPLICATE']});
  expect(row('/faq')?.issues).toEqual(['UNEXPECTED_EXCLUSION']);
  expect(row('/uk/faq')).toMatchObject({status: 'PENDING', current: false});
  expect(row('/catalog')).toMatchObject({status: 'PENDING', current: false, issues: ['UNEXPECTED_INDEX']});
  expect(row('/uk/p/deskbeam')).toMatchObject({status: 'INDEXED', issues: ['UNEXPECTED_INDEX']});
  expect(row('/p/deskbeam')).toMatchObject({status: 'EXCLUDED', issues: []});
  expect(row('/en/faq')).toMatchObject({status: 'EXCLUDED', issues: []});
  expect(row('/demo')).toMatchObject({status: 'PENDING', current: true});
  expect(row('/uk/demo')?.status).toBe('NOT_CHECKED');
});

it('requires a newer crawl of the same URL after the first observation to count a refresh', () => {
  const prior = {...observation, inspections: [indexed, {...indexed, path: '/uk'}]};
  const later = {...prior, observedAt: second, inspections: [indexed,
    {...indexed, path: '/uk', crawledAt: '2024-06-05T00:00:00Z'},
    {...indexed, path: '/faq', crawledAt: '2024-06-05T00:00:00Z'}]};
  expect(coverage(later, prior).rows.filter(row => row.refreshed).map(row => row.path)).toEqual(['/uk']);
  expect(() => coverage(prior, later)).toThrow();
  for (const change of [{release: 'b'.repeat(40)}, {property: 'shop.example.test'}, {launchedAt: indexed.crawledAt}]) {
    expect(() => coverage({...later, ...change}, prior)).toThrow();
  }
});

it('rejects unsupported properties, arbitrary URLs, duplicate records and impossible observation dates', () => {
  for (const change of [{property: previewOrigin}, {release: ''}, {observedAt: '2024-05-30T00:00:00Z'},
    {withdrawn: ['/demo']}, {inspections: [indexed, indexed]}, {inspections: [{...indexed, crawledAt: second}]},
    {inspections: [{...indexed, path: '/checkout'}]}, {inspections: [{...indexed, finding: 'UNCHECKED'}]},
    {inspections: [{...indexed, query: 'unexpected'}]}]) {
    expect(() => coverage({...observation, ...change})).toThrow();
  }
});
