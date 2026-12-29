import {Suspense} from 'react';
import {AccountSkeleton} from '@/components/page-skeleton';
import {hasLocale} from 'next-intl';
import {getTranslations, setRequestLocale} from 'next-intl/server';
import {notFound} from 'next/navigation';
import {ReviewHistory} from '@/components/account/review-history';
import {StoreShell} from '@/components/store-shell';
import {routing, type StoreLocale} from '@/i18n/routing';
import {cabinetPageSize} from '@/lib/cabinet-pages';
import {reviewPageNumber} from '@/lib/reviews';
import {readStoreAuth} from '@/server/auth/store-session';
import {getCatalogDatabase} from '@/server/catalog/publication';
import {getReviewHistory} from '@/server/reviews/reviews';

type Props = {params: Promise<{locale: string}>; searchParams: Promise<{page?: string | string[]; perPage?: string | string[]}>};
export async function generateMetadata({params}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({locale, namespace: 'Reviews'});
  return {title: t('title') + ' | FOGHORNBAY', robots: {index: false, follow: false}};
}

export default async function Feedback({params, searchParams}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const query = await searchParams;
  const page = reviewPageNumber(query.page);
  const size = cabinetPageSize(query.perPage, 10);
  return <StoreShell scope="feedback" className="cabinet-shell" alternateHref={'/cabinet/feedback?page=' + page + '&perPage=' + size}>
    <Suspense fallback={<AccountSkeleton section="reviews" />}><FeedbackContent locale={locale} page={page} size={size} /></Suspense>
  </StoreShell>;
}

async function FeedbackContent({locale, page, size}: {locale: StoreLocale; page: number; size: number}) {
  const {session} = await readStoreAuth();
  const owner = session.status === 'authenticated' ? session.user.id : null;
  const history = owner ? await getReviewHistory(await getCatalogDatabase(), owner, locale, page, size) : null;
  return <ReviewHistory size={size} owner={owner} locale={locale} history={history} />;
}
