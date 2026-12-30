import {hasLocale} from 'next-intl';
import {getTranslations, setRequestLocale} from 'next-intl/server';
import {notFound} from 'next/navigation';
import {StoreShell} from '@/components/store-shell';
import {Receipt} from '@/components/checkout/receipt';
import {routing} from '@/i18n/routing';
import {readStoreAuth} from '@/server/auth/store-session';
import {readOrderSuccess} from '@/server/checkout/success';
import {getDatabase} from '@/server/db';

type Props = {params: Promise<{locale: string; orderId: string}>};
export async function generateMetadata({params}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({locale, namespace: 'Checkout'});
  return {title: t('placed') + ' | FOGHORNBAY', robots: {index: false, follow: false}};
}
export default async function SuccessPage({params}: Props) {
  const {locale, orderId} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const {session} = await readStoreAuth();
  if (session.status !== 'authenticated') notFound();
  const order = await readOrderSuccess(getDatabase(), session.user.id, orderId, locale);
  if (!order) notFound();
  return <StoreShell scope="receipt" alternateHref={'/checkout/success/' + order.id}><Receipt owner={session.user.id} locale={locale} order={order} /></StoreShell>;
}
