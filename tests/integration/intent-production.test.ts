import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {productionOrigin} from '@/env/origins';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {loadHostedCatalog, seedHostedCatalog} from '../../prisma/seed/hosted';
import {temporaryDatabase} from './temporary-database';

vi.mock('server-only', () => ({}));
vi.mock('@netlify/functions', () => ({getContext: () => ({ip: '192.0.2.3'})}));
vi.mock('@/env/runtime', () => runtime);
vi.mock('@/env/server', () => ({getServerEnv: () => ({BETTER_AUTH_URL: productionOrigin, BETTER_AUTH_SECRET: secret})}));
vi.mock('@/server/db', () => ({getDatabase: () => db}));
const runtime = {deployment: {stage: 'production'}};
const storage = temporaryDatabase(assertLocalDatabase(process.env.DATABASE_URL, 'test'));
const {db} = storage;
const secret = 'fixture-only'.repeat(4);
const access = {account: 'a'.repeat(32), token: 'fake-'.repeat(9)};
const {POST} = await import('@/app/api/catalog/search/route');
const {productionBudget, productionIndex} = await import('@/server/catalog/intent/production');
const {publicCatalog} = await import('../../scripts/intent/catalog');
const {model} = await import('@/server/catalog/intent/cloudflare');
const http = vi.fn<typeof fetch>();
const send = (query: string, locale = 'en', mode = 'cloudflare') => POST(new Request(productionOrigin + '/api/catalog/search', {
  method: 'POST', headers: {'content-type': 'application/json', origin: productionOrigin},
  body: JSON.stringify({query, locale, mode})
}));

describe('Production AI search with isolated PostgreSQL and mock inference', () => {
  beforeAll(async () => {
    await storage.migrate();
    const {setManualRate} = await import('@/server/pricing/exchange-rates');
    await setManualRate(db, '40.00');
    await seedHostedCatalog(db, 'fixture', (await loadHostedCatalog()).digest);
    vi.stubGlobal('fetch', http);
    vi.stubEnv('CI', undefined);
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('STORE_AI_SEARCH', 'cloudflare');
    vi.stubEnv('STORE_AI_ACCESS', access.account + ':' + access.token);
  }, 60000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await storage.close();
  });

  it('requires Production and valid server settings, rejects fixture mode and skips exact SKUs', async () => {
    runtime.deployment.stage = 'preview';
    expect((await send('example')).status).toBe(404);
    runtime.deployment.stage = 'production';
    vi.stubEnv('STORE_AI_ACCESS', 'invalid');
    expect((await send('example')).status).toBe(404);
    vi.stubEnv('STORE_AI_ACCESS', access.account + ':' + access.token);
    expect((await send('example', 'en', 'fixture')).status).toBe(409);
    expect((await (await send('FB-RIL-SLV')).json()).products[0].slug).toBe('rill-podcast');
    expect(http).not.toHaveBeenCalled();
  });

  it('matches both packed catalogs, ignores stale text and sends only the query', async () => {
    const catalog = await publicCatalog();
    for (const locale of ['en', 'uk'] as const) {
      const rows = catalog[locale];
      const index = productionIndex(db, rows, access)!.index;
      expect(index.size).toBe(84);
      expect(productionIndex(db, [{...rows[0], name: 'changed'}], access)).toBeNull();
      const embedding = index.get('rill-podcast')!.vector;
      http.mockResolvedValueOnce(Response.json({data: [{index: 0, embedding}]}));
      const response = await send('my audio setup', locale);
      expect(response.status).toBe(200);
      const result = await response.json();
      expect(result.fallback).toBe(false);
      expect(result.products[0].slug).toBe('rill-podcast');
      expect(JSON.parse(String(http.mock.calls.at(-1)![1]?.body))).toEqual({model, input: ['my audio setup'], encoding_format: 'float'});
    }
    expect(http).toHaveBeenCalledTimes(2);
  });

  it('shares limits across workers and pauses further inference after a quota refusal', async () => {
    http.mockClear();
    const other = storage.worker();
    try {
      const one = productionBudget(db, secret, '192.0.2.4');
      const two = productionBudget(other, secret, '192.0.2.4');
      await expect(one.reserve(false)).rejects.toThrow();
      const slots = await Promise.allSettled(Array.from({length: 7}, (_, i) => (i % 2 ? one : two).reserve(true)));
      expect(slots.filter(s => s.status === 'fulfilled')).toHaveLength(6);
      http.mockResolvedValueOnce(new Response(null, {status: 429}));
      const result = await (await send('Nocturne')).json();
      expect(result.fallback).toBe(true);
      expect(result.products[0].slug).toBe('nocturne-lamp');
      await expect(productionBudget(other, secret, '192.0.2.5').reserve(true)).rejects.toThrow('paused');
      expect((await (await send('Nocturne')).json()).fallback).toBe(true);
      expect(http).toHaveBeenCalledOnce();
    } finally {
      await other.$disconnect();
    }
  });
});
