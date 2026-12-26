import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const signal = new AbortController().signal;
const data = {products: [], categories: []};
const fetcher = vi.fn<typeof fetch>(async url => Response.json(String(url).includes('/tree?') ? [] : data));

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fetcher.mockClear();
});

describe('in-memory catalog lookups', () => {
  it('reuses a fresh home tree by locale without extending a restored snapshot or replacing newer data', async () => {
    const {loadCatalogTree, rememberHomeTree} = await import('@/lib/catalog-cache');
    const home = [{name: 'Audio', productCount: 2, href: '/audio', children: [], products: [], image: null}];
    const now = Date.now();
    rememberHomeTree('uk', home, now - 50_000);
    expect(await loadCatalogTree('uk', signal)).toBe(home);
    await loadCatalogTree('en', signal);
    expect(fetcher).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    rememberHomeTree('uk', home, now - 50_000);
    expect(await loadCatalogTree('uk', signal)).toEqual([]);
    rememberHomeTree('uk', home, now);
    rememberHomeTree('uk', home, now + 80_000);
    expect(await loadCatalogTree('uk', signal)).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('serves each tree for one minute without extending expiry on a hit', async () => {
    const {loadCatalogTree} = await import('@/lib/catalog-cache');
    await loadCatalogTree('uk', signal);
    await loadCatalogTree('en', signal);
    vi.advanceTimersByTime(59_999);
    await loadCatalogTree('uk', signal);
    expect(fetcher).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    await loadCatalogTree('uk', signal);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('separates locales, reuses normalized terms and expires even empty results', async () => {
    const {loadSuggestions, clearSuggestionCache} = await import('@/lib/catalog-cache');
    const read = () => loadSuggestions('en', 'a & b', signal);
    await read();
    await loadSuggestions('uk', 'a & b', signal);
    vi.advanceTimersByTime(29_999);
    expect(await loadSuggestions('en', '  a & b ', signal)).toEqual(data);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]).toEqual(['/api/catalog/search?locale=en&q=a+%26+b', {signal, cache: 'no-store'}]);
    vi.advanceTimersByTime(1);
    await read();
    clearSuggestionCache();
    await read();
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('evicts the least recently used term when the twenty slots fill', async () => {
    const {loadSuggestions} = await import('@/lib/catalog-cache');
    const read = (index: number) => loadSuggestions('uk', 'item' + index, signal);
    for (let i = 0; i < 20; i++) await read(i);
    await read(0);
    await read(20);
    await read(0);
    expect(fetcher).toHaveBeenCalledTimes(21);
    await read(1);
    expect(fetcher).toHaveBeenCalledTimes(22);
  });

  it('never retains failures, malformed results or a response after cancellation', async () => {
    const {loadCatalogTree, loadSuggestions} = await import('@/lib/catalog-cache');
    fetcher.mockResolvedValueOnce(new Response(null, {status: 429})).mockResolvedValueOnce(Response.json({}));
    await expect(loadCatalogTree('en', signal)).rejects.toThrow();
    await expect(loadCatalogTree('en', signal)).rejects.toThrow();
    await expect(loadCatalogTree('en', signal)).resolves.toEqual([]);
    const cancel = new AbortController();
    const stale = loadSuggestions('en', 'camera', cancel.signal);
    cancel.abort();
    await expect(stale).rejects.toMatchObject({name: 'AbortError'});
    await loadSuggestions('en', 'camera', signal);
    expect(fetcher).toHaveBeenCalledTimes(5);
  });
});
