'use client';

import {FiShoppingCart} from '@/components/ui/store-icons';
import {Package} from 'lucide-react';
import {useTranslations} from 'next-intl';
import {useEffect, useState} from 'react';
import {useStoreSession} from '@/components/auth/session-provider';
import {useCartMembership} from '@/components/catalog/product-cart-provider';
import {ProductRail} from '@/components/catalog/product-rail';
import {cardData} from '@/lib/catalog-query';
import {ButtonIcon, Button, buttonVariants} from '@/components/ui/button';
import {LoadingState, SkeletonRows} from '@/components/ui/loading';
import {formatMoney, formatStoreDate} from '@/i18n/format';
import {Link} from '@/i18n/navigation';
import type {StoreLocale} from '@/i18n/routing';
import type {PersonalHomeData} from '@/lib/personal-home';

export function PersonalHome({locale}: {locale: StoreLocale}) {
  const {session} = useStoreSession();
  const owner = session.status === 'authenticated' ? session.user.id : null;
  if (session.status === 'unavailable') return null;
  return <HomeActivity key={JSON.stringify([owner, locale])} owner={owner} locale={locale} />;
}

function HomeActivity({owner, locale}: {owner: string | null; locale: StoreLocale}) {
  const t = useTranslations('PersonalHome');
  const cartText = useTranslations('Cart');
  const orderText = useTranslations('Orders');
  const viewed = useTranslations('Viewed');
  const {refresh} = useStoreSession();
  const {cart} = useCartMembership();
  const count = typeof cart === 'string' ? 0 : cart.lines.reduce((sum, line) => sum + line.quantity, 0);
  const [home, setHome] = useState<PersonalHomeData | 'failed' | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!owner) return;
    let pending: AbortController | null = null;
    async function load() {
      if (!owner || document.hidden || pending) return;
      const request = new AbortController();
      pending = request;
      try {
        const response = await fetch('/api/account/home?locale=' + locale, {
          headers: {'x-store-owner': owner}, cache: 'no-store', signal: request.signal
        });
        if (request.signal.aborted) return;
        if (response.status === 401 || response.status === 409) {
          setHome(null);
          await refresh();
          return;
        }
        if (!response.ok) throw new Error('Home activity unavailable');
        const data: PersonalHomeData = await response.json();
        if (!request.signal.aborted) setHome(data);
      } catch { if (!request.signal.aborted) setHome('failed'); }
      finally {if (pending === request) pending = null;}
    }
    function hide() {
      pending?.abort();
      pending = null;
      setHome(null);
    }
    function visibility() {if (document.hidden) hide(); else void load();}
    function restored(event: PageTransitionEvent) {if (event.persisted) void load();}
    void load();
    window.addEventListener('focus', load);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', restored);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      pending?.abort();
      window.removeEventListener('focus', load);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', restored);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [owner, locale, attempt, refresh]);

  const order = home && home !== 'failed' ? home.latestOrder : null;
  return <>
    {owner && !home && <div className="mt-6"><LoadingState label={t('loading')}><SkeletonRows count={1} /></LoadingState></div>}
    {home && home !== 'failed' && home.recentlyViewed.length > 0 &&
      <ProductRail id="home-viewed" title={viewed('title')} href="/cabinet/reviewed" products={home.recentlyViewed.map(cardData)} locale={locale} />}
    {(count > 0 || order) && <div className="home-activity">
      {count > 0 && <section aria-labelledby="home-cart" className="home-activity-card">
        <FiShoppingCart aria-hidden="true" /><div><h2 id="home-cart">{cartText('title')}</h2><p>{cartText('count', {count})}</p></div>
        <Link className={buttonVariants({variant: 'outline'})} href="/cart"><ButtonIcon action="cart" />{t('continueCart')}</Link>
      </section>}
      {order && <section aria-labelledby="home-order" className="home-activity-card">
        <Package aria-hidden="true" /><div><h2 id="home-order">{t('latestOrder')}</h2>
          <p><time dateTime={order.placedAt}>{formatStoreDate(locale, new Date(order.placedAt))}</time> · {orderText(order.status)}</p>
          <strong>{formatMoney(locale, order.total)}</strong></div>
        <Link className={buttonVariants({variant: 'outline'})} prefetch={false} href={'/cabinet/orders/' + order.id}><ButtonIcon action="orderDetails" />{orderText('detail')}</Link>
      </section>}
    </div>}
    {home === 'failed' && <div className="mt-6 flex flex-wrap items-center gap-3">
      <p role="status">{t('failed')}</p><Button icon="retry" variant="outline" onClick={() => {setHome(null); setAttempt(n => n + 1);}}>{cartText('retry')}</Button>
    </div>}
  </>;
}
