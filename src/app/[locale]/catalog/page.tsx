import {publicMetadata} from '@/lib/store-seo';
import {hasLocale} from 'next-intl';
import {getTranslations, setRequestLocale} from 'next-intl/server';
import {notFound} from 'next/navigation';
import {routing} from '@/i18n/routing';
import {ListingResults} from '@/components/listing-results';
import {parseCatalogQuery, type CatalogParams} from '@/lib/catalog-query';
import {getCatalogListing} from '@/server/catalog/category-tree';
import {getCatalogDatabase} from '@/server/catalog/publication';

export const dynamic = 'force-dynamic';
type Props = {params: Promise<{locale: string}>; searchParams: Promise<CatalogParams>};

export async function generateMetadata({params, searchParams}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({locale});
  const title = (await searchParams).new === '1' ? t('Directory.newArrivals') : t('Store.catalog');
  return publicMetadata(locale, '/catalog', {title, description: t('Store.catalogDescription')});
}

export default async function CatalogPage({params, searchParams}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const t = await getTranslations('Directory');
  const filters = await searchParams;
  const query = parseCatalogQuery(filters);
  const {categories, collections, listing} = await getCatalogListing(await getCatalogDatabase(), locale, query);
  const selectedCollection = collections.find(collection => collection.slug === query.collection);
  const title = query.search ? t('searchTitle', {query: query.search})
    : query.newArrivals ? t('newArrivals') : selectedCollection?.title ?? t(query.promotional ? 'promotional' : 'title');
  return <>
    <h1 className="text-page-title leading-tight wrap-anywhere">{title}</h1>
    <div className="mt-8">
      <ListingResults locale={locale} listing={listing} params={filters} path="/catalog"
        categories={categories} collections={collections} />
    </div>
  </>;
}
