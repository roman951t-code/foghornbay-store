import type {ReactNode} from 'react';
import {useClientMessages, type PageScope} from '@/i18n/client-messages';
import {PageTranslations} from '@/i18n/page-translations';
import {cn} from '@/lib/utils';
import {BackToTop} from './back-to-top';
import {StoreFooter} from './store-footer';
import {StoreHeader} from './store-header';
import {LocalizedServiceStrip} from './service-strip';

function LocalizedPage({scope, children}: {scope: PageScope; children: ReactNode}) {
  const messages = useClientMessages(scope);
  return <PageTranslations messages={messages}>{children}</PageTranslations>;
}

export function StoreShell({scope, alternateHref, header, className, children}: {
  scope?: PageScope;
  alternateHref?: string | null; header?: ReactNode; className?: string; children: ReactNode;
}) {
  return <div className="flex min-h-svh flex-col">
    {header ?? <StoreHeader alternateHref={alternateHref} />}
    <LocalizedServiceStrip />
    <main id="main" tabIndex={-1} className={cn('store-content mx-auto w-full max-w-(--store-max-width) flex-1', className)}>
      {scope ? <LocalizedPage scope={scope}>{children}</LocalizedPage> : children}
    </main>
    <StoreFooter />
    <BackToTop />
  </div>;
}
