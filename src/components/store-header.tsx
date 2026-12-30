import {StorefrontImage} from '@/components/ui/store-image';
import {intentMode} from '@/env/intent';
import {getMessages, getTranslations} from 'next-intl/server';
import {Link} from '@/i18n/navigation';
import {Preferences} from './preferences';
import {IntentSearch} from './intent-search';
import {HeaderSearch} from './header-search';
import {HeaderCompare} from './header-compare';
import {HeaderCart} from './header-cart';
import {HeaderWishlist} from './header-wishlist';
import {StoreNavigation} from '@/app/_components/store-navigation';
import {CatalogDialog} from './catalog-dialog';
import {StoreSidebar} from './store-sidebar';
import {AccountControl} from './auth/account-control';

export async function StoreHeader({alternateHref}: {alternateHref?: string | null}) {
  const [t, uk, en] = await Promise.all([
    getTranslations('Store'),
    getTranslations({locale: 'uk', namespace: 'Home'}),
    getTranslations({locale: 'en', namespace: 'Home'})
  ]);
  const intent = intentMode();
  const copy = intent && (await getMessages()).IntentSearch;
  return <>
    <a href="#main" className="sr-only rounded bg-primary font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-gutter focus:z-40 focus:px-4 focus:py-3">
      {t('skip')}
    </a>
    <header id="store-header" tabIndex={-1} className="store-chrome sticky top-0 z-30 border-b border-white/20 px-1">
      <div className="store-header mx-auto max-w-(--store-max-width)">
        <div className="header-brand">
          <StoreSidebar><StoreNavigation inDialog /></StoreSidebar>
          <Link href="/" aria-label={t('brandHome')} className="hidden min-h-control items-center rounded min-[430px]:inline-flex">
            <StorefrontImage src="/brand/foghornbay-mark.png" alt="" width={92} height={88} className="h-12 w-auto min-[768px]:hidden" />
            <StorefrontImage src="/brand/foghornbay-wordmark.png" alt="" width={380} height={83} className="hidden h-auto w-[210px] min-[768px]:block" />
          </Link>
        </div>
        <div className="header-discovery">
          <CatalogDialog label={t('catalog')} className="header-catalog" />
          <HeaderSearch intent={copy && <IntentSearch copy={copy} cloudflare={intent === 'cloudflare'} />} />
        </div>
        <nav aria-label={t('primaryNav')} className="header-actions">
          <AccountControl />
          <HeaderCompare />
          <HeaderWishlist />
          <HeaderCart />
          <Preferences alternateHref={alternateHref} labels={{uk: uk('languageShort'), en: en('languageShort')}} />
        </nav>
      </div>
    </header>
  </>;
}
