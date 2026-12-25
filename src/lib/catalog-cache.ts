// Only public navigation and suggestions live here, in the current browser document.
// HTTP responses remain no-store. Never persist search text or share it between visitors.
import {normalizeSearch, type CatalogBranch, type SearchSuggestions} from './catalog-query';
import type {StoreLocale} from '@/i18n/routing';

function catalogCache<T>(capacity: number, lifetime: number, valid: (value: T) => boolean) {
  const entries = new Map<string, {value: T; expires: number}>();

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

    const response = await fetch(url, {signal, cache: 'no-store'});
    if (!response.ok) throw new Error('Catalog unavailable');
    const value: T = await response.json();
    signal.throwIfAborted();
    if (!valid(value)) throw new Error('Invalid catalog response');

    entries.delete(url);
    if (entries.size >= capacity) entries.delete(entries.keys().next().value!);
    entries.set(url, {value, expires: Date.now() + lifetime});
    return value;
  }

  return {read, clear: () => entries.clear()};
}

const trees = catalogCache<CatalogBranch[]>(2, 60_000, Array.isArray);
const suggestions = catalogCache<SearchSuggestions>(20, 30_000,
  data => Array.isArray(data?.products) && Array.isArray(data?.categories));

export function loadCatalogTree(locale: StoreLocale, signal: AbortSignal) {
  return trees.read('/api/catalog/tree?locale=' + locale, signal);
}

export function loadSuggestions(locale: StoreLocale, term: string, signal: AbortSignal) {
  const params = new URLSearchParams({locale, q: normalizeSearch(term)});
  return suggestions.read('/api/catalog/search?' + params, signal);
}

export const clearSuggestionCache = suggestions.clear;
