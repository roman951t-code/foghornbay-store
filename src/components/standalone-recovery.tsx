'use client';

import {useSyncExternalStore} from 'react';
import {routing, storeLocale, storePath, type StoreLocale} from '@/i18n/routing';
import uk from '../../messages/uk.json';
import en from '../../messages/en.json';
import {RecoveryFrame, RecoveryPanel} from './recovery-panel';
import {Providers} from './providers';
import '@/app/globals.css';

// These two fallbacks render without a locale layout or translation provider.
const subscribe = () => () => {};
function pathLocale(): StoreLocale {
  return storeLocale(window.location.pathname.split('/')[1]);
}

export function StandaloneRecovery({retry}: {retry?: () => void}) {
  const locale = useSyncExternalStore(subscribe, pathLocale, () => routing.defaultLocale);
  const t = locale === 'en' ? en : uk;
  const home = storePath(locale, '/');
  const title = retry ? t.PageError.title : t.NotFound.title;
  const body = <Providers>
    <title>{title + ' | FOGHORNBAY'}</title>
    <RecoveryFrame home={home} standalone={t.ServiceStrip}>
      {retry ? <RecoveryPanel title={title} description={t.PageError.description} home={home}
        homeLabel={t.NotFound.home} retry={retry} action={t.Directory.retry} />
        : <RecoveryPanel title={title} description={t.NotFound.description} home={home}
          homeLabel={t.NotFound.home} catalog={storePath(locale, '/catalog')} action={t.Store.catalog} />}
    </RecoveryFrame>
  </Providers>;
  return retry ? <html lang={locale} suppressHydrationWarning><body>{body}</body></html> : <div lang={locale}>{body}</div>;
}
