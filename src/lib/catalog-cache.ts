// Only public navigation and suggestions live here, in the current browser document.
// HTTP responses remain no-store. Never persist search text or share it between visitors.
import {normalizeSearch, type CatalogBranch, type SearchSuggestions} from './catalog-query';
import type {StoreLocale} from '@/i18n/routing';

function catalogCache<T>(capacity: number, lifetime: number, valid: (value: T) => boolean) {
  let generation = 0;
  const entries = new Map<string, {value: T; expires: number}>();

  function remember(url: string, value: T, readAt: number) {
    const expires = readAt + lifetime;
    const now = Date.now();
    if (readAt > now || expires <= now || (entries.get(url)?.expires ?? 0) >= expires) return;
    entries.delete(url);
    if (entries.size >= capacity) entries.delete(entries.keys().next().value!);
    entries.set(url, {value, expires});
  }

  async function read(url: string, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    const cached = entries.get(url);
    if (cached) {
      entries.delete(url);
      if (cached.expires > Date.now()) {
        entries.set(url, cached);
        return cached.value;
      }
    }

    // Expiry starts when the read began, even if the network delays the response.
    const started = Date.now();
    const seen = generation;
    const response = await fetch(url, {signal, cache: 'no-store'});
    if (!response.ok) throw new Error('Catalog unavailable');
    const value: T = await response.json();
    signal.throwIfAborted();
    if (!valid(value)) throw new Error('Invalid catalog response');

    if (generation !== seen || started + lifetime <= Date.now()) throw new Error('Superseded catalog read');
    remember(url, value, started);
    return value;
  }

  return {read, remember, clear: () => { generation++; entries.clear(); }};
}

const trees = catalogCache<CatalogBranch[]>(2, 60_000, Array.isArray);
const suggestions = catalogCache<SearchSuggestions>(20, 30_000,
  data => Array.isArray(data?.products) && Array.isArray(data?.categories));

const treeUrl = (locale: StoreLocale) => '/api/catalog/tree?locale=' + locale;

// A restored or prefetched home page must not refresh the lifetime of an older tree.
export function rememberHomeTree(locale: StoreLocale, value: CatalogBranch[], readAt: number) {
  if (Number.isFinite(readAt)) trees.remember(treeUrl(locale), value, readAt);
}

export function loadCatalogTree(locale: StoreLocale, signal: AbortSignal) {
  return trees.read(treeUrl(locale), signal);
}

export function loadSuggestions(locale: StoreLocale, term: string, signal: AbortSignal) {
  const params = new URLSearchParams({locale, q: normalizeSearch(term)});
  return suggestions.read('/api/catalog/search?' + params, signal);
}

export const clearSuggestionCache = suggestions.clear;
export function clearCatalogCache() {
  trees.clear();
  suggestions.clear();
}

const withoutLocale = (pathname: string) => pathname.replace(/^\/(?:uk|en)(?=\/|$)/, '') || '/';

export function isPublicCatalogPath(pathname: string) {
  const path = withoutLocale(pathname);
  return path === '/' || path === '/catalog' || path.startsWith('/p/') || path.startsWith('/c/');
}

// Personal wishlists, cart and checkout own their own reads. Never replace a checkout draft.
export function hasServerOffers({pathname, search}: Pick<Location, 'pathname' | 'search'>) {
  if (isPublicCatalogPath(pathname)) return true;
  const path = withoutLocale(pathname);
  return path === '/cabinet/reviewed' || (path === '/wishlist' && new URLSearchParams(search).has('shared'));
}
