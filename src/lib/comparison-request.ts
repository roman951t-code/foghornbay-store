import type {StoreLocale} from '@/i18n/routing';
import type {ComparisonItem} from './comparison';
import {isPreview} from './indexing';

export async function loadComparisonCatalog(locale: StoreLocale, signal: AbortSignal): Promise<ComparisonItem[]> {
  const response = await fetch('/api/catalog/compare?locale=' + locale, {
    signal, cache: 'no-store', referrerPolicy: 'no-referrer', mode: 'same-origin', redirect: 'error',
    // The private host authenticates requests before they reach the public catalog handler.
    credentials: isPreview ? 'same-origin' : 'omit'
  });
  if (!response.ok) throw new Error('Comparison unavailable');
  const items = await response.json();
  if (!Array.isArray(items)) throw new Error('Invalid comparison catalog');
  return items;
}
