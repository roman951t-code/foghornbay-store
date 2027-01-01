import {Suspense} from 'react';
import {AccountSkeleton} from '@/components/page-skeleton';
import {hasLocale} from 'next-intl';
import {getTranslations, setRequestLocale} from 'next-intl/server';
import {notFound} from 'next/navigation';
import {StoreShell} from '@/components/store-shell';
import {ProfilePage} from '@/components/account/profile-page';
import {routing, type StoreLocale} from '@/i18n/routing';
import {readStoreAuth} from '@/server/auth/store-session';
import {getDatabase} from '@/server/db';
import {countryNames} from '@/server/account/country-names';
import {readProfile} from '@/server/account/profile';

type Props = {params: Promise<{locale: string}>};
export async function generateMetadata({params}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({locale, namespace: 'Profile'});
  return {title: t('title') + ' | FOGHORNBAY', robots: {index: false, follow: false}};
}
export default async function Cabinet({params}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  return <StoreShell scope="profile" className="cabinet-shell" alternateHref="/cabinet">
    <Suspense fallback={<AccountSkeleton section="profile" />}><ProfileContent locale={locale} /></Suspense>
  </StoreShell>;
}

async function ProfileContent({locale}: {locale: StoreLocale}) {
  const {session} = await readStoreAuth();
  const profile = session.status === 'authenticated' ? await readProfile(getDatabase(), session.user.id) : null;
  return <ProfilePage countries={countryNames(locale)} profile={profile} />;
}
