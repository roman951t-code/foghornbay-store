import {Suspense} from 'react';
import {AccountSkeleton} from '@/components/page-skeleton';
import {hasLocale} from 'next-intl';
import {getTranslations, setRequestLocale} from 'next-intl/server';
import {headers} from 'next/headers';
import {notFound} from 'next/navigation';
import {SessionPage} from '@/components/account/session-page';
import {StoreShell} from '@/components/store-shell';
import {routing, type StoreLocale} from '@/i18n/routing';
import {getAuth} from '@/server/auth';

type Props = {params: Promise<{locale: string}>};
export async function generateMetadata({params}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({locale, namespace: 'Sessions'});
  return {title: t('title') + ' | FOGHORNBAY', robots: {index: false, follow: false}};
}

export default async function Sessions({params}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  return <StoreShell scope="sessions" className="cabinet-shell" alternateHref="/cabinet/sessions">
    <Suspense fallback={<AccountSkeleton section="sessions" />}><SessionContent locale={locale} /></Suspense>
  </StoreShell>;
}

async function SessionContent({locale}: {locale: StoreLocale}) {
  const requestHeaders = await headers();
  const list = await getAuth().api.listStoreSessions({headers: requestHeaders}).catch(() => null);
  return <SessionPage list={list} locale={locale} />;
}
