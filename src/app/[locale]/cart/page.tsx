import {hasLocale} from 'next-intl';
import {getTranslations, setRequestLocale} from 'next-intl/server';
import {notFound} from 'next/navigation';
import {CartContent} from '@/components/cart/cart-content';
import {StoreShell} from '@/components/store-shell';
import {routing} from '@/i18n/routing';

type Props = {params: Promise<{locale: string}>};

export async function generateMetadata({params}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({locale, namespace: 'Cart'});
  return {title: t('title') + ' | FOGHORNBAY', robots: {index: false, follow: false}};
}

export default async function CartPage({params}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const t = await getTranslations('Cart');
  return <StoreShell>
    <h1 className="mb-5 text-page-title font-semibold leading-tight">{t('title')}</h1>
    <CartContent locale={locale} surface="page" />
  </StoreShell>;
}
