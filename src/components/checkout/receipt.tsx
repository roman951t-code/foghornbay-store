'use client';
import {useEffect} from 'react';
import {DiscountAmount} from '@/components/catalog/discount-amount';
import {clearCheckout, readCheckout} from '@/lib/checkout-session';
import {useTranslations} from 'next-intl';
import {useStoreSession} from '@/components/auth/session-provider';
import {Link} from '@/i18n/navigation';
import {formatMoney, storeTimeZone} from '@/i18n/format';
import type {StoreLocale} from '@/i18n/routing';
import type {OrderReceipt} from '@/lib/checkout-view';
import {ButtonIcon, buttonVariants} from '@/components/ui/button';
import {CheckoutLineMeta} from './line-meta';
import './checkout.css';

export function Receipt({locale, owner, order}: {locale: StoreLocale; owner: string; order: OrderReceipt}) {
  const {session} = useStoreSession();
  const t = useTranslations('Checkout');
  const carriers = useTranslations('Carriers');
  const orders = useTranslations('Orders');
  useEffect(() => {
    if (session.status === 'authenticated' && session.user.id === owner && readCheckout(owner)?.pending?.body.quoteId === order.quoteId) clearCheckout();
  }, [owner, session, order.quoteId]);
  if (session.status !== 'authenticated' || session.user.id !== owner) return <p>{t('signInReceipt')}</p>;
  return <article className="checkout-wrap receipt">
    <h1 className="checkout-title">{t('placed')}</h1>
    <p>{t('demo')}</p><section className="checkout-panel">
      <h2>{t('orderNumber')}</h2><p data-order-id>{order.id}</p>
      <time dateTime={order.placedAt}>{new Intl.DateTimeFormat(locale, {dateStyle: 'long', timeZone: storeTimeZone}).format(new Date(order.placedAt))}</time>
      <ul className="receipt-lines">{order.items.map(item => <li key={item.sku}><div><strong>{item.name}</strong>
        <CheckoutLineMeta line={item} /></div><span>{formatMoney(locale, item.amount)}</span></li>)}</ul>
      <dl className="checkout-amounts"><div><dt>{t('subtotal')}</dt><dd>{formatMoney(locale, order.subtotal)}</dd></div>
        <div><dt>{t('discount')}</dt><dd><DiscountAmount locale={locale} amount={order.discount} /></dd></div>
        <div><dt>{t('delivery')}{order.carrier && <> · {carriers(order.carrier)}</>}</dt><dd>{formatMoney(locale, order.shipping)}</dd></div>
        <div className="checkout-total"><dt>{t('total')}</dt><dd>{formatMoney(locale, order.total)}</dd></div></dl>
    </section><div className="flex flex-wrap gap-3"><Link href={'/cabinet/orders/' + order.id} className={buttonVariants({variant: 'outline'})}><ButtonIcon action="orderDetails" />{orders('detail')}</Link>
      <Link href="/catalog" className={buttonVariants()}><ButtonIcon action="catalog" />{t('catalog')}</Link></div>
  </article>;
}
