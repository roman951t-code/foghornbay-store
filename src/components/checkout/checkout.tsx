'use client';

import {useToast} from '@/components/ui/toast';
import {DiscountAmount} from '@/components/catalog/discount-amount';
import {StorefrontImage} from '@/components/ui/store-image';
import {useEffect, useEffectEvent, useRef, useState, type FormEvent} from 'react';
import {useTranslations} from 'next-intl';
import {z} from 'zod';
import type {CartPresentation} from '@/lib/cart-presentation';
import {loadCartPresentation} from '@/lib/load-cart-presentation';
import {ImageOff} from 'lucide-react';
import {AccountControl} from '@/components/auth/account-control';
import {useStoreSession} from '@/components/auth/session-provider';
import {saveCheckoutDetails} from '@/app/actions/profile';
import {useCartMembership} from '@/components/catalog/product-cart-provider';
import {ButtonIcon, Button} from '@/components/ui/button';
import {LoadingState, QuoteSkeleton, SkeletonRows, Spinner} from '@/components/ui/loading';
import {formatMoney, storeTimeZone} from '@/i18n/format';
import {Link, useRouter} from '@/i18n/navigation';
import type {StoreLocale} from '@/i18n/routing';
import {readCheckout, storeCheckout, type Fields, type Pending} from '@/lib/checkout-session';
import {checkoutWaitMs, withCheckoutDeadline} from '@/lib/checkout-deadline';
import {addressFrom, checkoutRequest, CheckoutError, checkoutStep, prepareAttempt, sameAddress, sameQuote, seen} from '@/lib/checkout-flow';
import {addressMatches, blankAddress, checkoutDetails, type CheckoutProfile} from '@/lib/profile';
import type {CheckoutQuoteRequest} from '@/lib/checkout-quote';
import {defaultCarrier, type DeliveryCarrier} from '@/lib/delivery';
import {orderRequest} from '@/lib/place-order';
import type {QuoteView as Quote} from '@/lib/checkout-view';
import {CheckoutFields, CheckoutMethods, emptyFields, Panel} from './checkout-fields';
import {CheckoutLineMeta} from './line-meta';
import './checkout.css';

function matchesProfile(fields: Fields, profile: CheckoutProfile | null) {
  return !!profile && fields.given === profile.names.given && fields.middle === profile.names.middle &&
    fields.family === profile.names.family && fields.email === profile.contacts.email && fields.phone === profile.contacts.phone &&
    addressMatches(profile.address, fields);
}

export function Checkout({locale, profile, countries}: {locale: StoreLocale; countries: Record<string, string>; profile: CheckoutProfile | null}) {
  const {session} = useStoreSession();
  const [guestCarrier, setGuestCarrier] = useState<DeliveryCarrier>();
  if (session.status !== 'authenticated') return <GuestCheckout locale={locale} carrier={guestCarrier ?? defaultCarrier} onCarrier={setGuestCarrier} />;
  const own = profile?.owner === session.user.id ? profile : null;
  return <AccountCheckout key={JSON.stringify([session.user.id, !!own])} owner={session.user.id} countries={countries}
    locale={locale} profile={own} guestCarrier={guestCarrier} />;
}

function GuestCheckout({locale, carrier, onCarrier}: {locale: StoreLocale; carrier: DeliveryCarrier; onCarrier: (value: DeliveryCarrier) => void}) {
  const {cart, couponCode} = useCartMembership();
  const t = useTranslations('Checkout');
  const cartText = useTranslations('Cart');
  const carriers = useTranslations('Carriers');
  const [view, setView] = useState<{cart: typeof cart; couponCode: string; data: CartPresentation | null} | null>(null);
  useEffect(() => {
    if (typeof cart === 'string' || !cart.lines.length) return;
    let current = true;
    loadCartPresentation(null, locale, cart, couponCode).then(data => {
      if (current) setView({cart, couponCode, data: data === 'cartChanged' ? null : data});
    }).catch(() => {if (current) setView({cart, couponCode, data: null});});
    return () => { current = false; };
  }, [cart, couponCode, locale]);
  const data = view?.cart === cart && view.couponCode === couponCode ? view.data : undefined;
  const reading = cart === 'loading' || (typeof cart === 'object' && cart.lines.length > 0 && data === undefined);
  return <div className="checkout-layout">
    <div className="checkout-sections"><Panel title={t('contact')}><div className="checkout-guest">
      <p>{t('signIn')}</p><AccountControl checkout /></div></Panel><CheckoutMethods carrier={carrier} onCarrier={onCarrier} /></div>
    <aside className="checkout-summary"><h2>{t('summary')}</h2>
      {reading && <LoadingState label={cartText('loading')}><SkeletonRows compact count={1} /></LoadingState>}
      {(cart === 'failed' || data === null) && <p role="status">{cartText('failed')}</p>}
      {data && <ul className="checkout-lines">{data.lines.map(line => <li key={line.variantId}>
        <div className="checkout-thumb">{line.image ? <StorefrontImage src={line.image.url} width={112} height={112} alt="" /> : <ImageOff size={20} />}</div>
        <div>{line.name ?? cartText('unavailableName')}<CheckoutLineMeta line={line} compactSku />
          <strong>{line.lineTotal && formatMoney(locale, line.lineTotal)}</strong></div></li>)}</ul>}
      <p>{typeof cart === 'object' && t('items', {count: cart.lines.reduce((n, l) => n + l.quantity, 0)})}</p>
      <dl className="checkout-amounts"><div><dt>{t('merchandiseTotal')}</dt><dd>{data?.totals ? formatMoney(locale, data.totals.total) : '—'}</dd></div>
        <div><dt>{t('delivery')} · {carriers(carrier)}</dt><dd>{t('pendingDelivery')}</dd></div></dl>
      <Button icon="confirm" disabled>{t('place')}</Button><Link href="/cart">{t('backCart')}</Link></aside>
  </div>;
}

function AccountCheckout({owner, locale, profile: initial, countries, guestCarrier}: {
  owner: string; countries: Record<string, string>; locale: StoreLocale; profile: CheckoutProfile | null; guestCarrier?: DeliveryCarrier;
}) {
  const t = useTranslations('Checkout');
  const carriers = useTranslations('Carriers');
  const personal = useTranslations('Profile');
  const {refresh} = useStoreSession();
  const toast = useToast();
  const messages = useTranslations('Toast');
  const {cart, cartUpdated, purchaseCompleted, couponCode, setCouponCode} = useCartMembership();
  const router = useRouter();
  const [profile, setProfile] = useState(initial);
  const [previous, setPrevious] = useState(initial);
  if (previous !== initial) { setPrevious(initial); setProfile(initial); }
  const [fields, setFields] = useState<Fields>(() => ({...emptyFields, carrier: guestCarrier, ...profile?.names, ...profile?.contacts, ...profile?.address?.fields}));
  const [saved, setSaved] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [invalid, setInvalid] = useState('');
  const detailsSaved = saved && matchesProfile(fields, profile);
  const [quote, setQuote] = useState<Quote | null>(null);
  const carrier = fields.carrier ?? quote?.carrier ?? defaultCarrier;
  const [pending, setPending] = useState<Pending | null>(null);
  const [coupon, setCoupon] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(true);
  const lifetime = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const focusRecovery = useRef(false);
  const focusDetails = useRef(false);
  const [cartWaitExpired, setCartWaitExpired] = useState(false);
  const ready = cart !== 'loading' || cartWaitExpired;

  useEffect(() => {
    if (busy || (!focusRecovery.current && !focusDetails.current)) return;
    // Wait for the disabled fieldset to be enabled and the new description to be mounted.
    const target = focusRecovery.current ? '.checkout-summary > button[type="submit"]:enabled' :
      invalid ? '[aria-invalid="true"]' : '#checkout-save-status';
    focusRecovery.current = false;
    focusDetails.current = false;
    const action = form.current?.querySelector<HTMLElement>(target);
    const panel = action?.closest('details');
    if (panel) panel.open = true;
    action?.focus({preventScroll: true});
    action?.scrollIntoView({block: 'center', behavior: 'instant'});
  }, [busy, message, feedback, invalid]);

  async function getQuote(request: CheckoutQuoteRequest) {
    const next = await checkoutRequest(lifetime.current!.signal, owner, locale, '/api/checkout/quote', request);
    const previous = request.kind === 'review' ? readCheckout(owner)?.acceptedFor : request.seen;
    if (!sameQuote(previous, next)) {
      setFields(current => ({...current, terms: false, privacy: false}));
    }
    setQuote(next);
    if (next.reason === 'expired' || next.reason === 'priceChanged') toast('warning', t(next.reason), 'inline');
    return next;
  }
  function quoteNotice(next: Quote, previous?: Quote) {
    const reason = next.reason === 'expired' ? t('expired') : next.reason === 'priceChanged' ? t('priceChanged')
      : next.reason === 'couponRemoved' ? t('couponRemoved') : '';
    const amounts = previous && previous.total.currency === next.total.currency && previous.total.minor !== next.total.minor
      ? t('totalChanged', {before: formatMoney(locale, previous.total), after: formatMoney(locale, next.total)}) : '';
    return [reason, amounts, t('changed')].filter(Boolean).join(' ');
  }
  function errorMessage(error: CheckoutError) {
    return error.status === 429 && !error.message ? t('rateLimited') : error.message;
  }
  function report(error: unknown) {
    const timeout = error instanceof DOMException && error.name === 'TimeoutError';
    const feedback = error instanceof CheckoutError ? errorMessage(error) : t(timeout ? 'quoteTimeout' : 'network');
    if (!(error instanceof CheckoutError)) setQuote(null);
    focusRecovery.current = true;
    setMessage(feedback);
    toast(error instanceof CheckoutError && error.status < 500 ? 'warning' : 'error', feedback, 'inline');
    if (error instanceof CheckoutError) {
      if (error.code === 'DETAILS_NOT_SAVED') { setSaved(false); router.refresh(); }
      if (['CART_CHANGED','OUT_OF_STOCK','EMPTY_CART','QUOTE_USED','QUOTE_EXPIRED','PRICE_CHANGED','QUOTE_CONFIRMATION_REQUIRED'].includes(error.code)) setQuote(null);
      if (error.status === 401 || error.status === 403) { setQuote(null); void refresh(); }
    }
  }
  function update(patch: Partial<Fields>) {
    const consent = 'terms' in patch || 'privacy' in patch;
    const next = {...fields, ...patch, ...(!consent && {terms: false, privacy: false})};
    const keepDetails = consent || 'carrier' in patch;
    if (!keepDetails) { setSaved(false); setFeedback(''); setInvalid(''); }
    setFields(next);
    storeCheckout(owner, next, pending, keepDetails && detailsSaved, consent && quote ? seen(quote) : undefined);
  }
  const initialize = useEffectEvent(async (signal: AbortSignal) => {
    const draft = readCheckout(owner);
    if (draft) {
      const current = draft.detailsSaved && !profile?.address?.hasOthers && matchesProfile(draft.fields, profile);
      // Keep unsaved input and pending retries. Use the current recipient information for saved drafts.
      const savedDetails = draft.detailsSaved && profile
        ? {...profile.names, ...profile.contacts, ...(profile.address?.fields ?? blankAddress)} : undefined;
      setFields(draft.pending || (current && draft.acceptedFor) ? draft.fields :
        {...draft.fields, ...savedDetails, terms: false, privacy: false});
      setPending(draft.pending);
      setSaved(current);
    }
    try {
      if (draft?.pending) { focusRecovery.current = true; setMessage(t('recover')); return; }
      if (typeof cart === 'string') throw new Error('Cart unavailable');
      let next = await getQuote({kind: 'review', locale});
      setCoupon(couponCode || next.couponCode || '');
      if (couponCode && couponCode !== next.couponCode) {
        next = await getQuote({kind: 'edit', locale, seen: seen(next), changes: {couponCode}});
      }
      if (next.reason === 'expired' || next.reason === 'priceChanged') {
        setMessage(quoteNotice(next));
      }
    } catch (error) { if (!signal.aborted) report(error); }
    finally { if (!signal.aborted) setBusy(false); }
  });
  useEffect(() => {
    if (!ready) {
      // Restore pending requests even if the initial account cart never arrives.
      const timer = window.setTimeout(() => setCartWaitExpired(true), checkoutWaitMs);
      return () => window.clearTimeout(timer);
    }
    const controller = new AbortController();
    lifetime.current = controller;
    queueMicrotask(() => { if (!controller.signal.aborted) void initialize(controller.signal); });
    return () => { controller.abort(); lock.current = false; };
  }, [ready, owner, locale]);

  async function run(action: () => Promise<void>) {
    const signal = lifetime.current?.signal;
    if (lock.current || !signal || signal.aborted) return;
    lock.current = true;
    setBusy(true); setMessage('');
    try { await action(); }
    catch (error) { if (!signal.aborted) report(error); }
    finally { if (!signal.aborted) { lock.current = false; setBusy(false); } }
  }
  function reviewQuote(next: Quote) {
    const code = next.couponCode ?? '';
    setCoupon(code);
    setCouponCode(code);
    setMessage(quoteNotice(next, quote ?? undefined));
  }
  async function editCoupon(value: string) {
    if (!quote) return;
    const next = await getQuote({kind: 'edit', locale, seen: seen(quote), changes: {couponCode: value || null}});
    if (value && !next.couponCode) toast('warning', t('couponRemoved'), 'inline');
    else toast(next.couponCode ? 'success' : 'info', messages(next.couponCode ? 'couponAdded' : 'couponRemoved'));
    reviewQuote(next);
  }
  async function place(attempt: Pending) {
    const signal = lifetime.current!.signal;
    try {
      const {orderId} = z.object({orderId: z.uuid()}).parse(await checkoutRequest(signal, owner, locale, '/api/checkout', attempt.body, attempt.key));
      // Keep the recovery record until the receipt mounts, even if navigation is interrupted.
      purchaseCompleted();
      toast('success', messages('orderPlaced'));
      router.replace('/checkout/success/' + orderId);
    } catch (error) {
      if (signal.aborted) return;
      focusRecovery.current = true;
      if (error instanceof CheckoutError && error.notPlaced) {
        const reset = {...fields, terms: false, privacy: false};
        setPending(null); setFields(reset); storeCheckout(owner, reset, null, detailsSaved); setQuote(null);
        throw error;
      }
      const notice = error instanceof CheckoutError && [401,403,429].includes(error.status) ? errorMessage(error) : t('recover');
      setMessage(notice);
      toast('warning', notice, 'inline');
      if (error instanceof CheckoutError && (error.status === 401 || error.status === 403)) void refresh();
    }
  }
  async function saveDetails(replaceOthers: boolean) {
    if (!profile || detailsSaved || pending) return;
    const {given, family, middle, email, phone, terms, privacy, carrier: selected = carrier, ...address} = fields;
    const parsed = checkoutDetails.safeParse({names: {given, family, middle},
      contacts: {email: email.trim(), phone: phone.trim()}, fields: address});
    if (!parsed.success) {
      const issue = parsed.error.issues[0].path;
      const key = String(issue[1] ?? (issue[0] === 'contacts' ? 'email' : 'given'));
      const message = issue[0] === 'fields' ? personal('invalidAddress') :
        issue[0] === 'names' ? personal('invalidName') :
        !issue[1] ? t('contactRequired') : key === 'phone' ? t('phoneInvalid') : t('emailInvalid');
      setFeedback(message);
      setInvalid(key);
      focusDetails.current = true;
      return;
    }
    setFeedback(personal('saving'));
    const signal = lifetime.current!.signal;
    const result = await withCheckoutDeadline(signal, () => saveCheckoutDetails(owner, profile.revision, parsed.data, replaceOthers))
      .catch(() => ({status: 'failed' as const}));
    if (signal.aborted) return;
    if (result.status !== 'saved') {
      focusDetails.current = true;
      setFeedback(personal(result.status));
      toast('warning', personal(result.status), 'inline');
      if (result.status === 'sessionChanged') await refresh(true);
      if (result.status === 'changed') router.refresh();
      return;
    }
    const next = {...parsed.data.names, ...parsed.data.contacts, ...parsed.data.fields, terms, privacy, carrier: selected};
    setProfile(result.profile);
    setFields(next);
    setSaved(true);
    focusDetails.current = true;
    setFeedback('');
    storeCheckout(owner, next, null, true);
    toast('success', personal('saved'), 'inline');
    void refresh(true);
    if (quote && (!sameAddress(next, quote.address) || carrier !== quote.carrier)) {
      const priced = await getQuote({kind: 'edit', locale, seen: seen(quote), changes: {address: addressFrom(next), carrier}});
      setMessage(quoteNotice(priced, quote));
    }
  }
  const step = checkoutStep(fields, quote, coupon, detailsSaved, pending);
  const needsConsent = step === 'consent' || step === 'place';
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    if (submitter?.getAttribute('name') === 'saveDetails') {
      const replaceOthers = new FormData(event.currentTarget).has('replaceOthers');
      await run(() => saveDetails(replaceOthers));
      return;
    }
    if (step === 'blocked' || step === 'consent') return;
    await run(async () => {
      if (pending) { await place(pending); return; }
      if (!quote) {
        cartUpdated();
        const next = await getQuote({kind: 'review', locale});
        setCoupon(next.couponCode ?? ''); setMessage(t('changed')); return;
      }
      if (step === 'review') {
        const code = coupon.trim().toUpperCase();
        const next = await getQuote({kind: 'edit', locale, seen: seen(quote), changes: {
          address: addressFrom(fields), carrier, ...(code !== (quote.couponCode ?? '') && {couponCode: code || null})}});
        reviewQuote(next); return;
      }
      if (!fields.terms || !fields.privacy) return;
      const body = orderRequest.safeParse({quoteId: quote.id, quoteRevision: quote.revision,
        recipientName: [fields.given.trim(), fields.middle.trim(), fields.family.trim()].filter(Boolean).join(' '),
        contactEmail: fields.email.trim() || undefined, contactPhone: fields.phone.trim() || undefined});
      if (!body.success) {
        setMessage(t('contactInvalid'));
        const email = form.current?.querySelector<HTMLInputElement>('[name="email"]');
        const panel = email?.closest('details');
        if (panel) panel.open = true;
        email?.focus();
        return;
      }
      const next = await getQuote({kind: 'confirm', locale, seen: seen(quote), terms: fields.terms, privacy: fields.privacy});
      if (!next.confirmed || !sameQuote(quote, next)) {
        reviewQuote(next); return;
      }
      const attempt = prepareAttempt(owner, fields, body.data);
      if (!attempt) { setMessage(t('storage')); toast('error', t('storage'), 'inline'); return; }
      setPending(attempt);
      await place(attempt);
    });
  }
  return <form ref={form} className="checkout-layout" onSubmit={submit}
    onInvalidCapture={e => { const section = (e.target as HTMLElement).closest('details'); if (section) section.open = true; }}>
    <CheckoutFields hasOthers={profile?.address?.hasOthers} fields={fields} update={update} countries={countries} carrier={carrier}
      disabled={busy || !!pending || !profile} saved={detailsSaved} feedback={feedback} invalid={invalid} />
    <aside className="checkout-summary"><h2>{t('summary')}</h2>
      {!quote && busy && <QuoteSkeleton />}
      {quote && <><div className="checkout-promo"><label htmlFor="checkout-code">{t('promo')}</label>
        <div><input id="checkout-code" placeholder={t('codeHint')} value={coupon} maxLength={64} disabled={busy || !!pending}
          onChange={e => setCoupon(e.target.value)} onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); void run(() => editCoupon(coupon.trim().toUpperCase())); }
          }} /><Button icon="applyCoupon" variant="outline" disabled={busy || !!pending} onClick={() => void run(() => editCoupon(coupon.trim().toUpperCase()))}>{t('apply')}</Button></div>
        <p className="checkout-hint">{t('promoHelp')}</p>
        {quote.couponCode && <div className="checkout-applied"><span>{quote.couponCode}</span>
          <button type="button" disabled={busy || !!pending} onClick={() => void run(() => editCoupon(''))}><ButtonIcon action="cancel" />{t('removeCode')}</button></div>}
      </div>
      <ul className="checkout-lines">{quote.lines.map(line => <li key={line.variantId}>
        <div className="checkout-thumb">{line.image ? <StorefrontImage src={line.image} width={112} height={112} alt="" /> : <ImageOff size={20} />}</div>
        <div><Link href={'/p/' + line.slug + '?sku=' + encodeURIComponent(line.sku)}>{line.name}</Link>
          <CheckoutLineMeta line={line} compactSku /><strong>{formatMoney(locale, line.net)}</strong></div>
      </li>)}</ul>
      <p>{t('items', {count: quote.lines.reduce((n,line) => n + line.quantity, 0)})}</p>
      <dl className="checkout-amounts">
        <div><dt>{t('subtotal')}</dt><dd>{formatMoney(locale, quote.subtotal)}</dd></div>
        <div><dt>{t('discount')}</dt><dd><DiscountAmount locale={locale} amount={quote.discount} /></dd></div>
        <div><dt>{t('delivery')} · {carriers(carrier)}</dt><dd>{quote.address ? formatMoney(locale, quote.shipping) : t('pendingDelivery')}</dd></div>
        <div className="checkout-total"><dt>{t('total')}</dt><dd data-checkout-total>{formatMoney(locale, quote.total)}</dd></div>
      </dl><p className="checkout-hint">{t('validUntil', {time: new Intl.DateTimeFormat(locale, {hour: '2-digit', minute: '2-digit', timeZone: storeTimeZone}).format(new Date(quote.expiresAt))})}</p></>}
      <div className="checkout-consents"><h3>{t('agreements')}</h3>{(['terms','privacy'] as const).map(key => <label key={key}>
        <input name={key} type="checkbox" checked={fields[key]} required={needsConsent} disabled={busy || !needsConsent}
          onChange={e => update({[key]:e.target.checked})} /><span>{t('accept')} <Link href={key === 'terms' ? '/terms' : '/privacy-policy'} target="_blank" rel="noopener">{t(key)}</Link><span className="checkout-required"> *</span></span>
      </label>)}</div>
      <p id="checkout-status" role="status" aria-live="polite" className="checkout-status">{busy ? <><Spinner /> {t('loading')}</> : message}</p>
      {!detailsSaved && !pending && <p className="checkout-hint">{t('saveFirst')}</p>}
      <Button icon={step === 'retry' || step === 'refresh' ? 'retry' : step === 'review' ? 'orderDetails' : 'confirm'} type="submit" aria-describedby="checkout-status" formNoValidate={!!pending || !quote}
        disabled={busy || step === 'blocked' || step === 'consent'}>
        {t(step === 'blocked' || step === 'consent' ? 'place' : step)}</Button>
      <Link href="/cart" className="checkout-back">{t('backCart')}</Link>
    </aside>
  </form>;
}
