import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('server-only', () => ({}));
const origin = 'http://localhost:3146';
const runtime = {deployment: null as object | null};
const check = vi.fn();
const search = vi.fn();
const database = {$queryRaw: async () => [{ready: false}]};
const getDatabase = vi.fn(() => database);
const report = vi.fn();
vi.mock('@/env/runtime', () => runtime);
vi.mock('@/env/server', () => ({getServerEnv: () => ({BETTER_AUTH_URL: origin})}));
vi.mock('@/server/db', () => ({getDatabase}));
vi.mock('@/server/limits/store', () => ({checkLimit: check}));
vi.mock('@/server/diagnostics/report', () => ({reportFailure: report}));
vi.mock('@/server/catalog/intent/search', () => ({searchByIntent: search}));
const {POST} = await import('@/app/api/catalog/search/route');

const send = (body: unknown, from = origin, type = 'application/json', suffix = '') => POST(new Request(
  origin + '/api/catalog/search' + suffix, {method: 'POST', headers: {origin: from, 'content-type': type},
    body: typeof body === 'string' ? body : JSON.stringify(body)}));
const example = {mode: 'fixture', query: '  sample  ', locale: 'uk'};

function enable() {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('STORE_AI_SEARCH', 'fixture');
}

afterEach(() => {
  vi.unstubAllEnvs();
  runtime.deployment = null;
  vi.clearAllMocks();
});

describe('local search request', () => {
  it('stays off by default, in production builds and in both hosted contexts', async () => {
    vi.stubEnv('STORE_AI_SEARCH', undefined);
    vi.stubEnv('NODE_ENV', 'development');
    expect((await send(example)).status).toBe(404);
    vi.stubEnv('STORE_AI_SEARCH', 'fixture');
    vi.stubEnv('NODE_ENV', 'production');
    expect((await send(example)).status).toBe(404);
    enable();
    for (const stage of ['production', 'preview']) {
      runtime.deployment = {stage};
      expect((await send(example)).status).toBe(404);
    }
    expect(check).not.toHaveBeenCalled();
    expect(getDatabase).not.toHaveBeenCalled();
  });

  it('rejects foreign origins, URL terms, oversized, extended and malformed input before database work', async () => {
    enable();
    expect((await send(example, 'https://example.invalid')).status).toBe(403);
    expect((await send(example, origin, 'text/plain')).status).toBe(415);
    expect((await send(example, origin, undefined, '?q=bad')).status).toBe(400);
    expect((await send('x'.repeat(8193))).status).toBe(413);
    for (const input of ['{', {}, {...example, locale: 'fr'}, {...example, id: 'extra'}, {...example, query: ' a '},
      {...example, query: 'x'.repeat(101)}]) expect((await send(input)).status).toBe(400);
    expect(check).not.toHaveBeenCalled();
    expect(getDatabase).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it('passes the complete 100-character intent to ranking', async () => {
    enable();
    const query = 'x'.repeat(100);
    search.mockResolvedValueOnce({products: [], fallback: false});
    expect((await send({...example, query})).status).toBe(200);
    expect(search).toHaveBeenCalledWith(database, 'uk', query, 'fixture');
  });

  it('does not accept a stale local-only notice after switching to Cloudflare', async () => {
    enable();
    vi.stubEnv('STORE_AI_SEARCH', 'cloudflare');
    expect((await send(example)).status).toBe(409);
    expect(check).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
    search.mockResolvedValueOnce({products: [], fallback: false});
    expect((await send({...example, mode: 'cloudflare'})).status).toBe(200);
    expect(search).toHaveBeenCalledWith(database, 'uk', 'sample', 'cloudflare');
    vi.stubEnv('NODE_ENV', 'production');
    expect((await send({...example, mode: 'cloudflare'})).status).toBe(404);
  });

  it('shares the existing limit, returns a private response and keeps provider failures out of diagnostics', async () => {
    enable();
    check.mockResolvedValueOnce({code: 'RATE_LIMITED', retryAfter: 3});
    expect((await send(example)).status).toBe(429);
    expect(check).toHaveBeenCalledWith('search');
    expect(search).not.toHaveBeenCalled();
    search.mockResolvedValueOnce({products: [], fallback: true});
    const reply = await send(example);
    expect(reply.status).toBe(200);
    expect(reply.headers.get('Cache-Control')).toBe('private, no-store');
    expect(search).toHaveBeenCalledWith(database, 'uk', 'sample', 'fixture');
    search.mockRejectedValueOnce(new Error('private sample'));
    const failed = await send(example);
    expect(failed.status).toBe(503);
    expect(await failed.json()).toBeNull();
    expect(report).not.toHaveBeenCalled();
  });
});
