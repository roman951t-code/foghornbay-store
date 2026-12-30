import type {ReactNode} from 'react';
import type {Metadata} from 'next';
import {hasLocale} from 'next-intl';
import {getTranslations, setRequestLocale} from 'next-intl/server';
import {headers} from 'next/headers';
import {notFound} from 'next/navigation';
import {ShoppingProviders, StoreDocument} from '@/components/store-document';
import {routing} from '@/i18n/routing';
import {readStoreAuth} from '@/server/auth/store-session';
import {storeIcons} from '@/lib/store-seo';

export function generateStaticParams() {
  return routing.locales.map(locale => ({locale}));
}

export async function generateMetadata({params}: {params: Promise<{locale: string}>}): Promise<Metadata> {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({locale, namespace: 'Home'});
  return {title: t('browserTitle') + ' | FOGHORNBAY', icons: storeIcons, description: t('description'), robots: {index: false, follow: false}};
}

export default async function LocaleLayout({children, params}: {children: ReactNode; params: Promise<{locale: string}>}) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const nonce = (await headers()).get('x-store-nonce') ?? undefined;
  return <StoreDocument locale={locale} nonce={nonce} auth={await readStoreAuth()}>
    <ShoppingProviders locale={locale}>{children}</ShoppingProviders>
  </StoreDocument>;
}
