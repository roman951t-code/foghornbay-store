import type {MetadataRoute} from 'next';
import {routing, storePath} from '@/i18n/routing';
import {isPreview} from '@/lib/indexing';
import {storeOrigin} from '@/lib/store-seo';

export default function robots(): MetadataRoute.Robots {
  if (isPreview) return {rules: {userAgent: '*', disallow: '/'}};
  const privatePaths = ['/cart', '/wishlist', '/checkout', '/cabinet'];
  const localized = routing.locales.flatMap(locale => privatePaths.map(path => storePath(locale, path)));
  return {
    rules: {userAgent: '*', allow: '/', disallow: ['/api/', ...localized]},
    sitemap: storeOrigin + '/sitemap.xml'
  };
}
