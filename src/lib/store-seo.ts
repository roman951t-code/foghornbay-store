import type {Metadata} from 'next';
import {clientEnv} from '@/env/client';
import {storePath, type StoreLocale} from '@/i18n/routing';
import {isPreview, mayIndex} from './indexing';

export const storeOrigin = new URL(clientEnv.NEXT_PUBLIC_APP_URL).origin;

export const storeIcons: Metadata['icons'] = {
  icon: [{url: '/favicon.svg', type: 'image/svg+xml'}],
  apple: [{url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png'}]
};

export function storeUrl(locale: StoreLocale, path: string) {
  return storeOrigin + storePath(locale, path);
}

type PageDetails = {
  title: string;
  description: string;
  alternate?: string | null;
  image?: string;
  hasQuery?: boolean;
};

export function publicMetadata(locale: StoreLocale, path: string, details: PageDetails) {
  const {alternate = path, description, image, hasQuery = false} = details;
  const title = details.title + ' | FOGHORNBAY';
  const canonical = storeUrl(locale, path);
  const other = locale === 'uk' ? 'en' : 'uk';
  const languages: Record<string, string> = {[locale]: canonical};
  if (alternate !== null) languages[other] = storeUrl(other, alternate);
  // The header mark is transparent. Shared links need a self-contained background.
  const images = image ? [storeOrigin + image] : [{
    url: storeOrigin + '/brand/foghornbay-share.png',
    width: 640, height: 640, type: 'image/png', alt: 'FOGHORNBAY'
  }];
  // Eligible pages use the default index policy. Cached articles share HTML with their
  // query variants, where the proxy alone adds noindex. Never emit a conflicting index tag.
  const robots = mayIndex(path, hasQuery) ? null : {index: false, follow: !isPreview};
  return {
    title, description, alternates: {canonical, languages}, robots,
    openGraph: {type: 'website', siteName: 'FOGHORNBAY', locale: locale === 'uk' ? 'uk_UA' : 'en_US',
      title, description, url: canonical, images},
    twitter: {card: 'summary', title, description, images}
  } satisfies Metadata;
}
