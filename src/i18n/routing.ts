import {defineRouting} from 'next-intl/routing';

export const routing = defineRouting({
  locales: ['uk', 'en'],
  defaultLocale: 'en',
  localePrefix: 'as-needed',
  alternateLinks: false,
  localeDetection: false
});

export type StoreLocale = (typeof routing.locales)[number];

export function storeLocale(value: string | undefined | null): StoreLocale {
  return routing.locales.find(locale => locale === value) ?? routing.defaultLocale;
}

// Canonical paths for responses and plain anchors outside next-intl navigation.
export function storePath(locale: StoreLocale, path: string) {
  if (locale === routing.defaultLocale) return path;
  return '/' + locale + (path === '/' ? '' : path);
}
