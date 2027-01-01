import {Suspense, type ReactNode} from 'react';
import {NextIntlClientProvider} from 'next-intl';
import {useClientMessages} from '@/i18n/client-messages';
import type {StoreLocale} from '@/i18n/routing';
import type {AuthFeatures, StoreSession} from '@/lib/auth';
import {ComparisonProvider} from './comparison-selection';
import {ToastProvider} from './ui/toast';
import {NavigationProgress} from './ui/navigation-progress';
import {Providers} from './providers';
import {SessionProvider} from './auth/session-provider';
import {OfferRefresh} from './catalog/offer-refresh';
import {ProductCartProvider} from './catalog/product-cart-provider';
import {WishlistProvider} from './catalog/wishlist-provider';
import {MdStar} from './ui/store-icons';
import '@/app/globals.css';

// Cart and wishlist membership reset their subtree whenever the shopper changes.
export function ShoppingProviders({locale, children}: {locale: StoreLocale; children: ReactNode}) {
  return <WishlistProvider><ProductCartProvider locale={locale}><OfferRefresh />{children}</ProductCartProvider></WishlistProvider>;
}

export function StoreDocument({locale, auth, nonce, children}: {
  locale: StoreLocale; nonce?: string; auth?: {session: StoreSession; features: AuthFeatures}; children: ReactNode;
}) {
  const messages = useClientMessages();
  return <html lang={locale} suppressHydrationWarning><body>
    {/* Reuse the same five shapes in every card, including partially filled ratings. */}
    <svg aria-hidden="true" className="absolute size-0"><defs>
      <g id="store-rating-row">{[0, 24, 48, 72, 96].map(x => <MdStar key={x} x={x} size={24} />)}</g>
    </defs></svg>
    <NextIntlClientProvider messages={messages}><Providers nonce={nonce}><SessionProvider initialSession={auth?.session} features={auth?.features}>
      <Suspense fallback={null}><NavigationProgress /></Suspense>
      <ToastProvider><ComparisonProvider>{children}</ComparisonProvider></ToastProvider>
    </SessionProvider></Providers></NextIntlClientProvider>
  </body></html>;
}
