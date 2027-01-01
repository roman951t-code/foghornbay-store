import type {StoreLocale} from '@/i18n/routing';
import {normalizeSearch} from './catalog-query';

const historyLimit = 8;
const key = (locale: StoreLocale) => 'foghorn.search.v1.' + locale;

export function readSearchHistory(locale: StoreLocale): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key(locale)) ?? '[]');
    if (!Array.isArray(stored)) return [];
    return stored.filter((item): item is string => typeof item === 'string').map(normalizeSearch).filter(Boolean).slice(0, historyLimit);
  } catch { return []; }
}

export function rememberSearch(locale: StoreLocale, value: string) {
  const query = normalizeSearch(value);
  if (!query) return;
  const recent = readSearchHistory(locale).filter(item => item.toLocaleLowerCase(locale) !== query.toLocaleLowerCase(locale));
  try { localStorage.setItem(key(locale), JSON.stringify([query, ...recent].slice(0, historyLimit))); }
  catch { /* The catalog remains usable when browser storage is unavailable. */ }
}

export function clearSearchHistory(locale: StoreLocale) {
  try { localStorage.removeItem(key(locale)); } catch { /* Storage may be disabled. */ }
}
