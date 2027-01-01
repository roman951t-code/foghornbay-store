import {Suspense} from 'react';
import {AccountSkeleton} from '@/components/page-skeleton';
import {hasLocale} from 'next-intl';
import {getTranslations, setRequestLocale} from 'next-intl/server';
import {notFound} from 'next/navigation';
import {ViewedHistory} from '@/components/account/viewed-history';
import {StoreShell} from '@/components/store-shell';
import {cabinetPageSize} from '@/lib/cabinet-pages';
import {parseCatalogQuery, type CatalogParams} from '@/lib/catalog-query';
import {routing, type StoreLocale} from '@/i18n/routing';
import {getRecentlyViewed} from '@/server/account/recently-viewed';
import {readStoreAuth} from '@/server/auth/store-session';
import {getCatalogDatabase} from '@/server/catalog/publication';

type Props = {params: Promise<{locale: string}>};
export async function generateMetadata({params}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({locale, namespace: 'Viewed'});
  return {title: t('title') + ' | FOGHORNBAY', robots: {index: false, follow: false}};
}

export default async function RecentlyViewedPage({params, searchParams}: Props & {searchParams: Promise<CatalogParams>}) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const query = await searchParams;
  const size = cabinetPageSize(query.perPage, 16);
  const {page} = parseCatalogQuery(query);
  return <StoreShell scope="viewed" className="cabinet-shell" alternateHref={'/cabinet/reviewed?page=' + page + '&perPage=' + size}>
    <Suspense fallback={<AccountSkeleton section="viewed" />}><ViewedContent locale={locale} page={page} size={size} /></Suspense>
  </StoreShell>;
}

async function ViewedContent({locale, page, size}: {locale: StoreLocale; page: number; size: number}) {
  const {session} = await readStoreAuth();
  const owner = session.status === 'authenticated' ? session.user.id : null;
  const history = owner ? await getRecentlyViewed(await getCatalogDatabase(), owner, locale) : null;
  return <ViewedHistory key={owner} owner={owner} history={history} locale={locale} requestedPage={page} size={size} />;
}
