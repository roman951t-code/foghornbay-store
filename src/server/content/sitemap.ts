import 'server-only';
import type {MetadataRoute} from 'next';
import type {PrismaClient} from '@/generated/prisma/client';
import {routing, type StoreLocale} from '@/i18n/routing';
import {isPreview, mayIndex, presentationRoots} from '@/lib/indexing';
import {storeUrl} from '@/lib/store-seo';
import {listInformationPages} from './public-content';

export async function getStoreSitemap(db: Pick<PrismaClient, '$transaction'>, at = new Date()): Promise<MetadataRoute.Sitemap> {
  if (isPreview) return [];
  return db.$transaction(async tx => {
    const groups = new Map<string, Partial<Record<StoreLocale, string>>>();
    for (const locale of routing.locales) {
      const articles = await listInformationPages(tx, locale, at);
      for (const path of [...presentationRoots, ...articles.map(page => '/' + page.slug)]) {
        if (!mayIndex(path, false)) continue;
        const urls = groups.get(path) ?? {};
        urls[locale] = storeUrl(locale, path);
        groups.set(path, urls);
      }
    }
    return Array.from(groups.values()).flatMap(languages =>
      Object.values(languages).map(url => ({url, alternates: {languages}})));
  }, {isolationLevel: 'RepeatableRead'});
}
