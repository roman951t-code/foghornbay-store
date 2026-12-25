import type {ReactNode} from 'react';
import {hasLocale} from 'next-intl';
import {setRequestLocale} from 'next-intl/server';
import {notFound} from 'next/navigation';
import {StoreDocument} from '@/components/store-document';
import {routing} from '@/i18n/routing';
import {storeIcons} from '@/lib/store-seo';

export const metadata = {icons: storeIcons, robots: {index: false, follow: false}};

export function generateStaticParams() {
  return routing.locales.map(locale => ({locale}));
}

export default async function InformationLayout({children, params}: {children: ReactNode; params: Promise<{locale: string}>}) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  return <StoreDocument locale={locale}>{children}</StoreDocument>;
}
