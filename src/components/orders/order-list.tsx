'use client';
import {StorefrontImage} from '@/components/ui/store-image';
import {VariantSummary} from '@/components/catalog/variant-summary';
import {DiscountAmount} from '@/components/catalog/discount-amount';
import {FiTruck} from '@/components/ui/store-icons';
import {CalendarDays, ChevronDown, CreditCard, ImageOff, Package, ReceiptText} from 'lucide-react';
import {useTranslations} from 'next-intl';
import {useStoreSession} from '@/components/auth/session-provider';
import {AccountNavigation} from '@/components/account/account-navigation';
import {CabinetEmpty} from '@/components/account/cabinet-empty';
import {CabinetPagination} from '@/components/account/cabinet-pagination';
import '@/components/account/cabinet-collections.css';
import {AccountControl} from '@/components/auth/account-control';
import {ButtonIcon, buttonVariants} from '@/components/ui/button';
import {Link} from '@/i18n/navigation';
import {formatMoney, formatStoreDate} from '@/i18n/format';
import type {StoreLocale} from '@/i18n/routing';
import {isDeliveryCarrier} from '@/lib/delivery';
import {customerOrderStage, type HistoryItem, type HistoryOrder, type OrderHistory} from '@/lib/orders';
import {CancelControl} from './cancel-control';
import {ReorderControl} from './reorder-control';
import './orders.css';

function Photo({item}: {item: HistoryItem}) {
  return <span className="order-photo">{item.image ? <StorefrontImage src={item.image} alt="" width={114} height={114} />
    : <ImageOff aria-hidden="true" size={22} />}</span>;
}

function OrderLine({item, locale}: {item: HistoryItem; locale: StoreLocale}) {
  const t = useTranslations('Orders');
  const cart = useTranslations('Cart');
  const product = <><Photo item={item} /><span>{item.name}</span></>;
  return <li>
    <div className="order-line-product">
      {item.productSlug
        ? <Link href={'/p/' + item.productSlug + '?sku=' + encodeURIComponent(item.sku)}>{product}</Link>
        : <div>{product}</div>}
      <div className="order-line-meta">
        <VariantSummary label={item.options.join(' · ')} sku={item.sku} />
        {!item.productSlug && <span>{t('archived')}</span>}
      </div>
    </div>
    <dl className="order-prices">
      <div><dt>{t('priceEach')}</dt><dd>{formatMoney(locale, item.unit)}</dd></div>
      <div><dt>{t('quantity')}</dt><dd>{item.quantity}</dd></div>
      <div className="order-line-amount"><dt>{cart('lineTotal')}</dt><dd><strong>{formatMoney(locale, item.amount)}</strong>
        {item.discount.minor !== '0' && <small className="card-saving">{t('saved', {amount: formatMoney(locale, item.discount)})}</small>}
      </dd></div>
    </dl>
  </li>;
}

function OrderDetails({order, locale}: {order: HistoryOrder; locale: StoreLocale}) {
  const t = useTranslations('Orders');
  const checkout = useTranslations('Checkout');
  const cart = useTranslations('Cart');
  const amount = (value: HistoryOrder['total']) => formatMoney(locale, value);
  const address = order.address;
  return <div className="order-detail-grid">
    <section>
      <h2><FiTruck aria-hidden="true" />{t('deliveryDetails')}</h2>
      <p>{order.recipient}</p>
      {address && <p>{[address.addressLine1, address.addressLine2, address.city, address.region, address.postalCode, order.countryName].filter(Boolean).join(', ')}</p>}
      {order.email && <p>{order.email}</p>}{order.phone && <p>{order.phone}</p>}
      <dl>
        <div><dt>{t('status')}</dt><dd>{t(order.status)}</dd></div>
        <div><dt>{t('fulfillment')}</dt><dd>{t(order.fulfillment)}</dd></div>
      </dl>
    </section>
    <section>
      <h2><ReceiptText aria-hidden="true" />{t('breakdown')}</h2>
      <dl>
        <div><dt>{checkout('payment')}</dt><dd>{t(order.payment ?? 'unknown')}</dd></div>
        <div><dt>{checkout('subtotal')}</dt><dd>{amount(order.subtotal)}</dd></div>
        {order.itemDiscount.minor !== '0' && <div><dt>{cart('discount')}</dt>
          <dd><DiscountAmount locale={locale} amount={order.itemDiscount} /></dd></div>}
        {order.coupon && <div><dt>{checkout('promo')} · {order.coupon}</dt>
          <dd><DiscountAmount locale={locale} amount={order.couponDiscount} /></dd></div>}
        <div><dt>{checkout('delivery')}</dt><dd>{amount(order.shipping)}</dd></div>
        <div className="order-grand-total"><dt>{checkout('total')}</dt><dd>{amount(order.total)}</dd></div>
      </dl>
    </section>
  </div>;
}

function OrderCard({order, locale, owner, focused, listQuery}: {listQuery: string; order: HistoryOrder; locale: StoreLocale; owner: string; focused: boolean}) {
  const t = useTranslations('Orders');
  const checkout = useTranslations('Checkout');
  const total = formatMoney(locale, order.total);
  const carriers = useTranslations('Carriers');
  const delivery = isDeliveryCarrier(order.shippingMethod) ? carriers(order.shippingMethod) :
    order.shippingMethod === 'demo-delivery' ? checkout('demoDelivery') : t(order.fulfillment);
  const date = formatStoreDate(locale, new Date(order.placedAt));
  const count = order.items.reduce((n, item) => n + item.quantity, 0);
  const stage = customerOrderStage(order);
  const photos = Array.from(new Map(order.items.map(item => [item.productId, item])).values());
  return <details className="order-card" open={focused || undefined} data-order={order.id}>
    <summary>
      <span className="order-stats">
        <time dateTime={order.placedAt}><CalendarDays aria-hidden="true" />{date}</time>
        <strong>{total}</strong>
        <span>{t('itemCount')} <b>{count}</b></span>
        {order.discount.minor !== '0' && <span className="card-saving">{t('saved', {amount: formatMoney(locale, order.discount)})}</span>}
      </span>
      <span className="order-thumbs" aria-hidden="true">
        {photos.slice(0, 4).map(item => <Photo item={item} key={item.productId} />)}
        {photos.length > 4 && <span>+{photos.length - 4}</span>}
      </span>
      <span className="order-chips">
        <span className="order-stage"><i className="order-status-dot" data-stage={stage} aria-hidden="true" />{t(stage)}</span>
        <span><CreditCard aria-hidden="true" />{order.payment ? checkout('demoPayment') : t('unknown')}</span>
        <span><FiTruck aria-hidden="true" />{delivery}</span>
      </span>
      <ChevronDown className="order-chevron" aria-hidden="true" />
      <span className="sr-only">{checkout('orderNumber')} {order.id}</span>
    </summary>
    <div className="order-body">
      <div className="order-controls">
        <h2><Package aria-hidden="true" />{t('contents')}</h2>
        <CancelControl owner={owner} id={order.id} eligible={stage === 'PENDING'} />
        <ReorderControl owner={owner} id={order.id} locale={locale} />
      </div>
      <ul className="order-lines">{order.items.map(item => <OrderLine key={item.variantId} item={item} locale={locale} />)}</ul>
      <OrderDetails order={order} locale={locale} />
      <p className="order-id">{checkout('orderNumber')} · {focused ? order.id : <Link href={'/cabinet/orders/' + order.id + listQuery}>{order.id}</Link>}</p>
    </div>
  </details>;
}

export function OrderList({owner, history, locale, focused, size, listQuery}: {
  size: number; listQuery: string;
  owner: string | null; history: OrderHistory | null; locale: StoreLocale; focused: boolean;
}) {
  const t = useTranslations('Orders');
  const listing = useTranslations('Listing');
  const {session} = useStoreSession();
  const allowed = !!owner && session.status === 'authenticated' && session.user.id === owner;
  return <article className={allowed && history?.orders.length === 0 ? 'cabinet-collection' : 'order-history'}>
    <h1 className={allowed ? 'sr-only' : 'order-title'}>{t(focused ? 'detail' : 'title')}</h1>
    {allowed && <AccountNavigation current="orders" />}
    {allowed && focused && <Link className="order-back" href={'/cabinet/orders' + listQuery}>{t('back')}</Link>}
    {!allowed || !history ? <section className="order-sign-in"><p>{t('signIn')}</p><AccountControl checkout /></section>
      : history.orders.length === 0 ? <CabinetEmpty tab="orders" title={t('empty')}>
        <Link className={buttonVariants()} href="/catalog"><ButtonIcon action="catalog" />{t('browse')}</Link>
      </CabinetEmpty>
      : <>{history.orders.map(order => <OrderCard key={order.id} order={order} locale={locale} owner={owner} focused={focused} listQuery={listQuery} />)}
      {!focused && <CabinetPagination label={listing('pagination')} page={history.page} pages={history.pages} size={size} />}</>}</article>;
}
