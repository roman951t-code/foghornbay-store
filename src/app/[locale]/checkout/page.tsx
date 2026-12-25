import {Suspense} from 'react';
import {CheckoutSkeleton} from '@/components/page-skeleton';
import {hasLocale} from 'next-intl';
import {getTranslations, setRequestLocale} from 'next-intl/server';
import {notFound} from 'next/navigation';
import {Checkout} from '@/components/checkout/checkout';
import {StoreShell} from '@/components/store-shell';
import {countryNames} from '@/server/account/country-names';
import {forCheckout, readProfile} from '@/server/account/profile';
import {readStoreAuth} from '@/server/auth/store-session';
import {getDatabase} from '@/server/db';
import {routing, type StoreLocale} from '@/i18n/routing';

type Props = {params: Promise<{locale: string}>};
export async function generateMetadata({params}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({locale, namespace: 'Checkout'});
  return {title: t('title') + ' | FOGHORNBAY', robots: {index: false, follow: false}};
}
export default async function CheckoutPage({params}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const t = await getTranslations('Checkout');
  return <StoreShell scope="checkout" alternateHref="/checkout" className="checkout-shell"><div className="checkout-wrap checkout-page">
    <h1 className="checkout-title" tabIndex={-1}>{t('title')}</h1><p className="checkout-demo">{t('demo')}</p>
    <Suspense fallback={<CheckoutSkeleton />}><CheckoutContent locale={locale} /></Suspense>
  </div></StoreShell>;
}

async function CheckoutContent({locale}: {locale: StoreLocale}) {
  const {session} = await readStoreAuth();
  const profile = session.status === 'authenticated' ? await readProfile(getDatabase(), session.user.id) : null;
  return <Checkout countries={countryNames(locale)} locale={locale} profile={profile && forCheckout(profile)} />;
}
