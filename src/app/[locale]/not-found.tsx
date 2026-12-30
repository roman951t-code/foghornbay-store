import {getLocale, getTranslations} from 'next-intl/server';
import {StoreShell} from '@/components/store-shell';
import {RecoveryPanel} from '@/components/recovery-panel';
import {storeLocale, storePath} from '@/i18n/routing';

export async function generateMetadata({params}: {params: Promise<{locale: string}>}) {
  const {locale} = await params;
  const t = await getTranslations({locale: storeLocale(locale), namespace: 'NotFound'});
  return {title: t('title') + ' | FOGHORNBAY', description: null};
}

export default async function LocaleNotFound() {
  const t = await getTranslations();
  const locale = storeLocale(await getLocale());
  return <StoreShell alternateHref={null} className="grid place-items-center">
    <RecoveryPanel title={t('NotFound.title')} description={t('NotFound.description')}
      home={storePath(locale, '/')} homeLabel={t('NotFound.home')} catalog={storePath(locale, '/catalog')} action={t('Store.catalog')} />
  </StoreShell>;
}
