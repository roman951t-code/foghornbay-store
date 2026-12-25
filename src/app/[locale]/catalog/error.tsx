'use client';

import {storeLocale, storePath} from '@/i18n/routing';
import {useLocale, useTranslations} from 'next-intl';
import {RecoveryPanel} from '@/components/recovery-panel';

export default function DirectoryError({retry}: {retry: () => void}) {
  const t = useTranslations();
  return <RecoveryPanel title={t('Directory.unavailable')} description={t('PageError.description')}
    home={storePath(storeLocale(useLocale()), '/')} homeLabel={t('NotFound.home')} retry={retry} action={t('Directory.retry')} />;
}
