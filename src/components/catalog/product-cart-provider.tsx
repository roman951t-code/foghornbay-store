'use client';

import {useToast} from '@/components/ui/toast';

import {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode} from 'react';
import {useTranslations} from 'next-intl';
import type {StoreLocale} from '@/i18n/routing';
import {clearStoreCart, mergeAccountCart, readAccountCart, setCartQuantity} from '@/app/actions/cart-products';
import {useStoreSession} from '@/components/auth/session-provider';
import type {CartEdit, CartFeedback, CartSnapshot} from '@/lib/cart';
import {clearGuestCart, changeGuestCartLine, loadMergedCart, readGuestCart} from '@/lib/guest-cart';
import {saleUnitPrice, type CartPresentationLine} from '@/lib/cart-presentation';
import type {Money} from '@/lib/pricing/money';

type CartState = CartSnapshot | 'loading' | 'failed';
type ReorderDialog = {opener: HTMLButtonElement; warnings: string[]};
type CartContextValue = {
  reorderDialog: ReorderDialog | null;
  showReorderedCart: (dialog: ReorderDialog) => void;
  dismissReorder: () => void;
  cart: CartState;
  membership: ReadonlySet<string> | 'loading' | 'failed';
  reload: () => Promise<void>;
  purchaseCompleted: () => void;
  cartUpdated: () => void;
  couponCode: string;
  setCouponCode: (code: string) => void;
  clearCart: (version: string) => Promise<CartFeedback>;
  observePrices: (lines: CartPresentationLine[]) => Set<string>;
  setQuantity: (variantId: string, quantity: CartEdit['quantity'], offer?: {price: Money; regular: Money | null}) => Promise<CartFeedback>;
};
const CartContext = createContext<CartContextValue | null>(null);

export function ProductCartProvider({locale, children}: {locale: StoreLocale; children: ReactNode}) {
  const {session} = useStoreSession();
  const userId = session.status === 'authenticated' ? session.user.id : null;
  return <CartMembership key={JSON.stringify([session.status, userId, locale])} userId={userId} locale={locale}
    unavailable={session.status === 'unavailable'}>{children}</CartMembership>;
}

function CartMembership({children, userId, locale, unavailable}: {
  children: ReactNode; userId: string | null; locale: StoreLocale; unavailable: boolean;
}) {
  const {refresh} = useStoreSession();
  const toast = useToast();
  const t = useTranslations('ProductCard');
  const messages = useTranslations('Toast');
  const [reorderDialog, setReorderDialog] = useState<ReorderDialog | null>(null);
  const [couponCode, setCouponCode] = useState('');
  const [cart, setCart] = useState<CartState>(unavailable ? 'failed' : 'loading');
  // Prices are display observations for this actor and language. Every cart amount still comes from the server.
  const observed = useRef(new Map<string, {regular: string; sale: string; markdown?: number; changed: boolean}>());
  const observePrices = useCallback((lines: CartPresentationLine[]) => {
    const changes = new Set<string>();
    for (const line of lines) {
      const sale = saleUnitPrice(line)?.minor;
      if (!line.unitPrice || sale === undefined) continue;
      const regular = line.unitPrice.minor;
      const before = observed.current.get(line.variantId);
      const changed = Boolean(before && (before.changed || before.regular !== regular || before.sale !== sale
        || (before.markdown !== undefined && before.markdown !== line.markdownBps)));
      observed.current.set(line.variantId, {regular, sale, markdown: line.markdownBps, changed});
      if (changed) changes.add(line.variantId);
    }
    return changes;
  }, []);
  const revision = useRef(0);
  const lifetime = useRef<AbortController | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const notify = useCallback(() => channel.current?.postMessage('changed'), []);
  const reload = useCallback(async () => {
    const signal = lifetime.current?.signal;
    if (unavailable || !signal || signal.aborted) return;
    const request = ++revision.current;
    const current = () => !signal.aborted && request === revision.current;
    try {
      const next = await (userId === null ? readGuestCart() : loadMergedCart(userId, locale,
        () => readAccountCart(userId), (batch, version) => mergeAccountCart(userId, batch, version), current, notify));
      if (current()) {
        const ids = new Set(next.lines.map(line => line.variantId));
        for (const id of observed.current.keys()) if (!ids.has(id)) observed.current.delete(id);
        if (!next.lines.length) setCouponCode('');
        setCart(next);
      }
    } catch {
      if (current()) setCart('failed');
    }
  }, [locale, userId, unavailable, notify]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    queueMicrotask(() => { if (!controller.signal.aborted) void reload(); });
    const onVisible = () => { if (document.visibilityState === 'visible') void reload(); };
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) void reload(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onPageShow);
    if (typeof BroadcastChannel !== 'undefined') {
      channel.current = new BroadcastChannel('foghorn-cart');
      channel.current.onmessage = () => { void reload(); };
    }
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onPageShow);
      channel.current?.close();
      channel.current = null;
    };
  }, [reload]);

  function report(result: CartFeedback, clearing = false) {
    if (clearing && result === 'removed') toast('success', messages('cartCleared'));
    else {
      const kind = result === 'added' || result === 'updated' ? 'success'
        : result === 'already' || result === 'removed' ? 'info' : result === 'failed' ? 'error' : 'warning';
      toast(kind, t(result), 'inline');
    }
    return result;
  }

  async function setQuantity(variantId: string, quantity: CartEdit['quantity'], offer?: {price: Money; regular: Money | null}): Promise<CartFeedback> {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || typeof cart === 'string') return 'failed';
    const edit = {variantId, quantity, version: cart.version};
    try {
      const server = await setCartQuantity(userId, locale, edit);
      if (signal.aborted) return 'sessionChanged';
      const result = server === 'guest' ? await changeGuestCartLine(edit, () => !signal.aborted) : server;
      if (result === 'added' && offer) observed.current.set(variantId, {
        regular: (offer.regular ?? offer.price).minor, sale: offer.price.minor, changed: false
      });
      if (result === 'sessionChanged') await refresh();
      else if (result === 'added' || result === 'updated' || result === 'removed') notify();
      return signal.aborted ? result : report(result);
    } catch {
      return signal.aborted ? 'sessionChanged' : report('failed');
    } finally {
      if (!signal.aborted) await reload();
    }
  }

  async function clearCart(version: string): Promise<CartFeedback> {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return 'sessionChanged';
    try {
      const server = await clearStoreCart(userId, version);
      if (signal.aborted) return 'sessionChanged';
      const result = server === 'guest' ? await clearGuestCart(version, () => !signal.aborted) : server;
      if (result === 'removed') notify();
      if (result === 'sessionChanged') await refresh();
      return signal.aborted ? result : report(result, true);
    } catch {
      return signal.aborted ? 'sessionChanged' : report('failed');
    } finally {
      if (!signal.aborted) await reload();
    }
  }

  const membership = useMemo(() => typeof cart === 'string' ? cart : new Set(cart.lines.map(line => line.variantId)), [cart]);
  async function retry() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return;
    setCart('loading');
    const session = await refresh();
    if (signal.aborted) return;
    if (session.status === 'unavailable') setCart('failed');
    else if (!unavailable && (session.status === 'authenticated' ? session.user.id : null) === userId) await reload();
    // A different actor mounts its own cart and loads it from that session.
  }
  function cartUpdated() { notify(); void reload(); }
  function showReorderedCart(dialog: ReorderDialog) {
    // The previous snapshot can be empty until the account cart reloads.
    setCart('loading');
    setReorderDialog(dialog);
    cartUpdated();
  }
  return <CartContext.Provider value={{cart, membership, reorderDialog, showReorderedCart, dismissReorder: () => setReorderDialog(null),
    setQuantity, observePrices, clearCart, couponCode, setCouponCode, cartUpdated, purchaseCompleted: () => { setCouponCode(''); cartUpdated(); }, reload: retry}}>{children}</CartContext.Provider>;
}

export function useCartMembership() {
  const cart = useContext(CartContext);
  if (!cart) throw new Error('Product purchase controls require ProductCartProvider');
  return cart;
}
