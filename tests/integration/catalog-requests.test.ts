import {afterEach, describe, expect, it, vi} from 'vitest';
import {previewOrigin, productionOrigin} from '@/env/origins';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('catalog requests through the private preview', () => {
  it.each(['en', 'uk'] as const)('keeps host access for every browser catalog read in %s', async locale => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', previewOrigin);
    const {loadCatalogTree, loadSuggestions} = await import('@/lib/catalog-cache');
    const {loadComparisonCatalog} = await import('@/lib/comparison-request');
    const read = vi.fn<typeof fetch>(async (url, options) => {
      const request = new Request(new URL(String(url), previewOrigin), options);
      if (request.credentials !== 'same-origin' || new URL(request.url).origin !== previewOrigin) {
        return new Response(null, {status: 401});
      }
      return Response.json(request.url.includes('/search?') ? {products: [], categories: []} : []);
    });
    vi.stubGlobal('fetch', read);
    const {signal} = new AbortController();
    await loadCatalogTree(locale, signal);
    await loadSuggestions(locale, 'arco', signal);
    expect(await loadComparisonCatalog(locale, signal)).toEqual([]);
    expect(read).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenLastCalledWith('/api/catalog/compare?locale=' + locale, {
      signal, credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
      cache: 'no-store', referrerPolicy: 'no-referrer'
    });
  });

  it.each([productionOrigin, 'http://localhost:3000', previewOrigin + '.example.org'])(
    'keeps comparison anonymous outside the exact preview at %s', async origin => {
      vi.stubEnv('NEXT_PUBLIC_APP_URL', origin);
      const {loadComparisonCatalog} = await import('@/lib/comparison-request');
      const read = vi.fn<typeof fetch>(async () => Response.json([]));
      vi.stubGlobal('fetch', read);
      await loadComparisonCatalog('en', new AbortController().signal);
      expect(read).toHaveBeenCalledWith('/api/catalog/compare?locale=en', expect.objectContaining({
        credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store'
      }));
    });

  it('keeps genuine denials and invalid responses retryable without caching them', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', previewOrigin);
    const {loadComparisonCatalog} = await import('@/lib/comparison-request');
    const read = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, {status: 401}))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json([{slug: 'paperleaf'}]));
    vi.stubGlobal('fetch', read);
    const load = () => loadComparisonCatalog('en', new AbortController().signal);
    await expect(load()).rejects.toThrow('Comparison unavailable');
    await expect(load()).rejects.toThrow('Invalid comparison catalog');
    await expect(load()).resolves.toEqual([{slug: 'paperleaf'}]);
    expect(read).toHaveBeenCalledTimes(3);
  });
});
