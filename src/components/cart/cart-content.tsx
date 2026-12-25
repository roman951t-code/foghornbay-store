'use client';

import {useToast} from '@/components/ui/toast';

import {StorefrontImage} from '@/components/ui/store-image';
import {useTranslations} from 'next-intl';
import {FiShoppingCart, FiTrash2} from '@/components/ui/store-icons';
import {ImageOff, Minus, Plus} from 'lucide-react';
import {useEffect, useEffectEvent, useRef, useState, type ComponentProps} from 'react';
import {useStoreSession} from '@/components/auth/session-provider';
import {useCartMembership} from '@/components/catalog/product-cart-provider';
import {ButtonIcon, Button, buttonVariants} from '@/components/ui/button';
import {QuantityOffer} from '@/components/catalog/quantity-offer';
import {DiscountAmount} from '@/components/catalog/discount-amount';
import {VariantSummary} from '@/components/catalog/variant-summary';
import {quantityOfferMinimum, quantityOfferPercent} from '@/lib/pricing/basket';
import {LoadingState, Shape, SkeletonRows, Spinner} from '@/components/ui/loading';
import {DialogClose} from '@/components/ui/dialog';
import {minorUnits, money} from '@/lib/pricing/money';
import {formatMoney} from '@/i18n/format';
import {Link} from '@/i18n/navigation';
import type {StoreLocale} from '@/i18n/routing';
import {maxCartQuantity, type CartFeedback, type CartSnapshot} from '@/lib/cart';
import {saleUnitPrice, type CartPresentation, type CartPresentationLine} from '@/lib/cart-presentation';
import {loadCartPresentation} from '@/lib/load-cart-presentation';
import './cart.css';

type Surface = 'dialog' | 'page';
type View = {snapshot: CartSnapshot; code: string; attempt: number; data: CartPresentation; changed: Set<string>};

function CartLink({surface, ...props}: ComponentProps<typeof Link> & {surface: Surface}) {
  const link = <Link {...props} />;
  return surface === 'dialog' ? <DialogClose asChild>{link}</DialogClose> : link;
}

export function CartContent({locale, surface}: {locale: StoreLocale; surface: Surface}) {
  const t = useTranslations('Cart');
  const feedbackText = useTranslations('ProductCard');
  const toast = useToast();
  const messages = useTranslations('Toast');
  const pendingCoupon = useRef<string | null>(null);
  const couponResult = useEffectEvent((invalid: boolean) => {
    if (invalid) toast('warning', t('invalidCoupon'), 'inline');
    else toast('success', messages('couponAdded'));
  });
  const {session} = useStoreSession();
  const owner = session.status === 'authenticated' ? session.user.id : null;
  const {cart, reload, setQuantity, observePrices, clearCart, couponCode, setCouponCode} = useCartMembership();
  const [view, setView] = useState<View | null>(null);
  const [failure, setFailure] = useState<CartSnapshot | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState(couponCode);
  const [previousCode, setPreviousCode] = useState(couponCode);
  if (previousCode !== couponCode) {
    setPreviousCode(couponCode);
    setDraft(couponCode);
  }
  const [clearVersion, setClearVersion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<CartFeedback | null>(null);
  const lock = useRef(false);
  const lastConflict = useRef<string | null>(null);
  const region = useRef<HTMLDivElement>(null);
  const focusedLine = useRef<string | null>(null);
  const refreshMembership = useEffectEvent(() => reload());

  useEffect(() => {
    if (typeof cart === 'string' || !cart.lines.length) return;
    let current = true;
    loadCartPresentation(owner, locale, cart, couponCode).then(async data => {
      if (!current) return;
      if (data === 'cartChanged') {
        if (lastConflict.current === cart.version) setFailure(cart);
        else {
          lastConflict.current = cart.version;
          await refreshMembership();
        }
        return;
      }
      lastConflict.current = null;
      if (couponCode && pendingCoupon.current === couponCode) {
        pendingCoupon.current = null;
        couponResult(Boolean(data.invalidCoupon || !data.couponDiscount));
      }
      setView({snapshot: cart, code: couponCode, attempt, data, changed: observePrices(data.lines)});
      setFailure(null);
    }).catch(() => { if (current) setFailure(cart); });
    return () => { current = false; };
  }, [cart, attempt, owner, locale, observePrices, couponCode]);

  useEffect(() => {
    if (typeof cart === 'string' || !focusedLine.current || cart.lines.some(line => line.variantId === focusedLine.current)) return;
    focusedLine.current = null;
    const root = region.current;
    if (root && (document.activeElement === document.body || root.contains(document.activeElement))) {
      (root.querySelector<HTMLElement>('[data-cart-name], [data-cart-empty]') ?? root).focus({preventScroll: true});
    }
  }, [cart]);

  const retry = () => {
    lastConflict.current = null;
    setFailure(null);
    if (typeof cart === 'string') void reload();
    else setAttempt(previous => previous + 1);
  };
  const refreshing = view?.code !== couponCode || view?.snapshot !== cart || view?.attempt !== attempt;
  async function edit(id: string, quantity: number) {
    if (lock.current || refreshing) return;
    lock.current = true;
    setBusy(true);
    setFeedback(null);
    try { setFeedback(await setQuantity(id, quantity)); }
    catch { setFeedback('failed'); }
    finally { lock.current = false; setBusy(false); }
  }

  async function confirmClear() {
    if (clearVersion === null || lock.current) return;
    lock.current = true;
    setBusy(true);
    try { setFeedback(await clearCart(clearVersion)); }
    catch { setFeedback('failed'); }
    finally { lock.current = false; setBusy(false); setClearVersion(null); }
  }

  let content;
  if (cart === 'failed' || failure === cart) {
    content = <div className="cart-read-state"><p role="alert">{t('failed')}</p>
      <Button icon="retry" variant="outline" onClick={retry}>{t('retry')}</Button></div>;
  } else if (cart !== 'loading' && !cart.lines.length) {
    content = <div className="cart-empty">
      <StorefrontImage className="dark:hidden" src="/cart/empty-light.png" width={200} height={200} alt="" />
      <StorefrontImage className="hidden dark:block" src="/cart/empty-dark.png" width={200} height={200} alt="" />
      <h2 data-cart-empty tabIndex={-1} className="text-xl font-semibold">{t('empty')}</h2>
      <CartLink surface={surface} href="/catalog" className={buttonVariants()}><ButtonIcon action="catalog" />{t('browse')}</CartLink>
    </div>;
  } else if (cart === 'loading' || !view) {
    content = <LoadingState label={t('loading')}>
      <div className="cart-layout">
        <div className="cart-summary grid gap-4">
          <Shape className="h-4 w-2/3" /><Shape className="h-8 w-1/2" />
          <Shape className="h-12 w-full" /><Shape className="mt-3 h-24 w-full" />
        </div>
        <div className="cart-items"><SkeletonRows count={cart === 'loading' ? 1 : Math.min(cart.lines.length, 3)} /></div>
      </div>
    </LoadingState>;
  } else {
    const visible = new Set(cart.lines.map(line => line.variantId));
    const total = !refreshing && view.data.totals ? formatMoney(locale, view.data.totals.total) : null;
    const count = cart.lines.reduce((sum, line) => sum + line.quantity, 0);
    const summary = <section className="cart-summary" aria-label={t('summary')}>
      <div className="cart-summary-head">
        <div className="cart-sum-row"><span>{t('total')}</span><strong data-cart-total>{refreshing ? '…' : total ?? t('totalPending')}</strong></div>
        <button type="button" className="cart-remove" aria-label={t('clearCart')} title={t('clearCart')}
          disabled={busy || refreshing} onClick={() => setClearVersion(cart.version)}><FiTrash2 size={19} aria-hidden="true" /></button>
      </div>
      {clearVersion !== null && <div className="cart-clear-confirm">
        <span>{t('confirmClear')}</span><Button variant="cancel" onClick={() => setClearVersion(null)}>{t('cancel')}</Button>
        <Button icon="delete" disabled={busy} onClick={() => void confirmClear()}>{t('clearCart')}</Button>
      </div>}
      <div className="cart-summary-actions">
        <p>{t('itemsLabel')} <span className="cart-count-pill">{count}</span></p>
        <CartLink surface={surface} href="/checkout" className={buttonVariants()}>
          <FiShoppingCart size={18} aria-hidden="true" />{t('checkout')}</CartLink>
      </div>
      <form className="cart-promo" onSubmit={event => {
        event.preventDefault();
        const code = draft.trim().toUpperCase();
        if (code && !refreshing) { pendingCoupon.current = code; setCouponCode(code); retry(); }
      }}>
        <label><span>{t('promo')}</span><input value={draft} maxLength={64} autoComplete="off" placeholder={t('promoPlaceholder')}
          onChange={event => setDraft(event.target.value)} /></label>
        <Button icon="applyCoupon" type="submit" variant="outline" disabled={refreshing || !draft.trim() || !view.data.totals}>
          {t('apply')}
        </Button>
        <div role="status" className="cart-promo-help">
          {busy || refreshing ? <><Spinner /> {t('loading')}</> : couponCode && view.data.invalidCoupon ? t('invalidCoupon')
            : couponCode && view.data.couponDiscount ? t('appliedCoupon', {code: couponCode}) : t('promoHelp')}
          {couponCode && <button type="button" onClick={() => { setCouponCode(''); setDraft(''); toast('info', messages('couponRemoved')); }}><ButtonIcon action="cancel" />{t('removeCoupon')}</button>}
        </div>
      </form>
      <details className="cart-details" open={surface === 'page' || undefined}>
        <summary>{t('summary')}</summary>
        <dl className="cart-breakdown">
          <div><dt>{t('subtotal')}</dt><dd>{!refreshing && view.data.totals ? formatMoney(locale, view.data.totals.subtotal) : '—'}</dd></div>
          <div><dt>{t('discount')}</dt><dd>{!refreshing && view.data.totals
            ? <DiscountAmount locale={locale} amount={view.data.totals.discount} /> : '—'}</dd></div>
          {!refreshing && view.data.couponDiscount && <div><dt>{t('promo')}</dt>
            <dd><DiscountAmount locale={locale} amount={view.data.couponDiscount} /></dd></div>}
          <div><dt>{t('shipping')}</dt><dd>{t('shippingPending')}</dd></div>
        </dl>
      </details>
    </section>;
    const items = <div className="cart-items" aria-busy={busy || refreshing}>
      <ul className="grid gap-3">
        {view.data.lines.filter(line => visible.has(line.variantId)).map(line => <CartRow key={line.variantId}
          line={line} locale={locale} surface={surface} changed={view.changed.has(line.variantId)}
          blocked={busy || refreshing} edit={edit} />)}
      </ul>
      {surface === 'page' && <Button icon="retry" variant="outline" className="cart-refresh" onClick={retry} disabled={refreshing || busy}>
        {t('refresh')}</Button>}
    </div>;
    content = <div className="cart-layout">
      {surface === 'dialog' ? <>{summary}{items}</> : <>{items}{summary}</>}
      <div className="cart-mobile-total"><span>{t('total')}</span>
        <strong data-cart-total>{refreshing ? '…' : total ?? t('totalPending')}</strong></div>
    </div>;
  }

  return <div className={'cart-content cart-' + surface} ref={region} tabIndex={-1}
    onFocusCapture={event => { focusedLine.current = event.target.closest<HTMLElement>('[data-cart-line]')?.dataset.cartLine ?? null; }}>
    <p role="status" className="cart-feedback">{feedback && feedbackText(feedback)}</p>
    {content}
  </div>;
}

type RowProps = {line: CartPresentationLine; locale: StoreLocale; surface: Surface; changed: boolean; blocked: boolean;
  edit: (id: string, quantity: number) => Promise<void>};

function CartRow({line, locale, surface, changed, blocked, edit}: RowProps) {
  const t = useTranslations('Cart');
  const card = useTranslations('ProductCard');
  const name = line.name ?? t('unavailableName');
  const label = line.sku ? name + ' · ' + line.sku : name;
  const limit = Math.min(maxCartQuantity, line.stock);
  const canReduce = line.quantity > 1 && limit > 0 && line.unitPrice !== null;
  const canIncrease = line.status === 'available' && line.quantity < limit;
  const unavailable = line.status === 'insufficientStock' ? (limit === maxCartQuantity && line.quantity > limit
    ? t('quantityLimit', {count: limit}) : limit ? t('limited', {count: limit}) : t('soldOut'))
    : line.status === 'unavailable' ? t('unavailable') : line.status === 'unpriced' ? t('unpriced') : null;
  const href = line.slug ? '/p/' + line.slug + (line.sku ? '?sku=' + encodeURIComponent(line.sku) : '') : null;
  // Observe the ordinary price separately so a quantity change is not a price-change warning.
  const applied = line.quantityPrice && line.quantity >= quantityOfferMinimum;
  const displayPrice = applied ? line.quantityPrice : saleUnitPrice(line);
  return <li className="cart-line" data-cart-line={line.variantId}>
    <div className="cart-photo">
      {line.image ? <StorefrontImage src={line.image.url} alt={line.image.alt} fill sizes="114px" className="object-contain" />
        : <ImageOff aria-hidden="true" className="size-6 text-muted-foreground" />}
    </div>
    <div className="cart-description">
      {href ? <CartLink surface={surface} href={href} className="cart-product-name" data-cart-name>{name}</CartLink>
        : <span className="font-semibold" tabIndex={-1} data-cart-name>{name}</span>}
      {line.sku && <p className="mt-1"><VariantSummary label={line.variantLabel} sku={line.sku} /></p>}
      {line.unitPrice && displayPrice && <p className="cart-unit-price">
        <strong>{formatMoney(locale, displayPrice)}</strong>
        {(line.markdownBps > 0 || applied) && <del className="text-muted-foreground">{formatMoney(locale, line.unitPrice)}</del>}
        {minorUnits(line.unitPrice) > minorUnits(displayPrice) && <DiscountAmount locale={locale}
          amount={money(line.unitPrice.currency, minorUnits(line.unitPrice) - minorUnits(displayPrice))} />}
      </p>}
      {line.quantityPrice && (applied
        ? <p className="quantity-applied card-saving">{card('quantityApplied', {percent: quantityOfferPercent})}</p>
        : <QuantityOffer price={formatMoney(locale, line.quantityPrice)} />)}
      {line.lineTotal && <p className="cart-line-total">{t('lineTotal')} · {formatMoney(locale, line.lineTotal)}</p>}
    </div>
    <button className="cart-remove" type="button" aria-label={t('remove', {name: label})} aria-disabled={blocked}
      onClick={() => { if (!blocked) void edit(line.variantId, 0); }}><FiTrash2 aria-hidden="true" size={18} /></button>
    <div className="cart-line-bottom">
      <div className="cart-stepper" role="group" aria-label={t('quantityFor', {name: label})}>
        <button type="button" aria-label={t('decrease', {name: label})} aria-disabled={blocked || !canReduce}
          onClick={() => { if (!blocked && canReduce) void edit(line.variantId, Math.min(limit, line.quantity - 1)); }}>
          <Minus size={16} aria-hidden="true" /></button>
        <span className="tabular-nums">{line.quantity}</span>
        <button type="button" aria-label={t('increase', {name: label})} aria-disabled={blocked || !canIncrease}
          onClick={() => { if (!blocked && canIncrease) void edit(line.variantId, line.quantity + 1); }}>
          <Plus size={16} aria-hidden="true" /></button>
      </div>
    </div>
    {(unavailable || changed) && <div className="cart-alert" role="status">
      {unavailable && <p>{unavailable}</p>}{changed && line.unitPrice && <p>{t('priceChanged')}</p>}
    </div>}
  </li>;
}
