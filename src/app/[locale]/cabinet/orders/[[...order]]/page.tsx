import {Suspense} from 'react';
import {AccountSkeleton} from '@/components/page-skeleton';
import {hasLocale} from 'next-intl';
import {getTranslations, setRequestLocale} from 'next-intl/server';
import {notFound} from 'next/navigation';
import {cabinetPageSize} from '@/lib/cabinet-pages';
import {routing, type StoreLocale} from '@/i18n/routing';
import {StoreShell} from '@/components/store-shell';
import {OrderList} from '@/components/orders/order-list';
import {readOrderHistory} from '@/server/orders/history';
import {readStoreAuth} from '@/server/auth/store-session';
import {getCatalogDatabase} from '@/server/catalog/publication';

type Props = {params: Promise<{locale: string; order?: string[]}>; searchParams: Promise<{page?: string | string[]; perPage?: string | string[]}>};
export async function generateMetadata({params}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({locale, namespace: 'Orders'});
  return {title: t('title') + ' | FOGHORNBAY', robots: {index: false, follow: false}};
}
export default async function OrdersPage({params, searchParams}: Props) {
  const {locale, order} = await params;
  if (!hasLocale(routing.locales, locale) || (order && order.length !== 1)) notFound();
  setRequestLocale(locale);
  // The language picker appends the current query and fragment.
  const path = '/cabinet/orders' + (order ? '/' + order[0] : '');
  const content = <OrdersContent locale={locale} order={order} searchParams={searchParams} />;
  return <StoreShell scope="orders" className="cabinet-shell" alternateHref={path}>
    {order ? content : <Suspense fallback={<AccountSkeleton section="orders" />}>{content}</Suspense>}
  </StoreShell>;
}

async function OrdersContent({locale, order, searchParams}: {locale: StoreLocale; order?: string[]; searchParams: Props['searchParams']}) {
  const {session} = await readStoreAuth();
  const owner = session.status === 'authenticated' ? session.user.id : null;
  const query = await searchParams;
  const size = cabinetPageSize(query.perPage, 10);
  const page = typeof query.page === 'string' && /^\d+$/.test(query.page) && Number.isSafeInteger(Number(query.page))
    ? Math.max(1, Number(query.page)) : 1;
  const history = owner ? await readOrderHistory(await getCatalogDatabase(), owner, locale, page, order?.[0], size) : null;
  if (order && !history?.orders.length) notFound();
  const listPage = order ? page : history?.page ?? 1;
  const paramsForList = new URLSearchParams();
  if (listPage > 1) paramsForList.set('page', String(listPage));
  if (size !== 10 || query.perPage) paramsForList.set('perPage', String(size));
  const suffix = paramsForList.size ? '?' + paramsForList : '';
  return <OrderList owner={owner} history={history} locale={locale} focused={!!order} size={size} listQuery={suffix} />;
}
