'use client';

import {storeLocale, storePath} from '@/i18n/routing';
import {useLocale, useTranslations} from 'next-intl';
import {RecoveryFrame, RecoveryPanel} from '@/components/recovery-panel';

export default function PageError({retry}: {retry: () => void}) {
  const t = useTranslations();
  const home = storePath(storeLocale(useLocale()), '/');
  return <RecoveryFrame home={home}>
    <RecoveryPanel title={t('PageError.title')} description={t('PageError.description')}
      home={home} homeLabel={t('NotFound.home')} retry={retry} action={t('Directory.retry')} />
  </RecoveryFrame>;
}
