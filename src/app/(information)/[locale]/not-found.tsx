import {storeLocale} from '@/i18n/routing';
import {getLocale} from 'next-intl/server';
import LocaleNotFound from '@/app/[locale]/not-found';
import {ShoppingProviders} from '@/components/store-document';

export {generateMetadata} from '@/app/[locale]/not-found';

export default async function InformationNotFound() {
  const locale = storeLocale(await getLocale());
  return <ShoppingProviders locale={locale}><LocaleNotFound /></ShoppingProviders>;
}
