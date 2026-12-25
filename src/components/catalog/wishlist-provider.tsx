'use client';

import {useToast} from '@/components/ui/toast';

import {createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode} from 'react';
import {useLocale, useTranslations} from 'next-intl';
import {clearSavedProducts, loadWishlist, readSavedIds, setSavedProduct} from '@/app/actions/wishlist';
import {useStoreSession} from '@/components/auth/session-provider';
import {savedBatchSize} from '@/lib/wishlist-pages';
import {guestWishes, isWishStorageChange, mergeGuestWishlist, setGuestWish} from '@/lib/guest-wishlist';

type Membership = ReadonlySet<string> | 'loading' | 'failed';
type Wishlist = {clear: () => Promise<void>; membership: Membership; change: (id: string, present: boolean) => Promise<void>; retry: () => Promise<void>};
const Context = createContext<Wishlist | null>(null);

async function withWishlistLock<T>(work: () => Promise<T>) {
  return navigator.locks ? navigator.locks.request('foghorn-wishlist', work) : work();
}

export function WishlistProvider({children}: {children: ReactNode}) {
  const {session} = useStoreSession();
  const user = session.status === 'authenticated' ? session.user.id : null;
  return <WishlistMembership key={JSON.stringify([session.status, user])} user={user} unavailable={session.status === 'unavailable'}>{children}</WishlistMembership>;
}

function WishlistMembership({user, unavailable, children}: {user: string | null; unavailable: boolean; children: ReactNode}) {
  const locale = useLocale();
  const toast = useToast();
  const messages = useTranslations('Toast');
  const {refresh} = useStoreSession();
  const [membership, setMembership] = useState<Membership>(unavailable ? 'failed' : 'loading');
  const revision = useRef(0);
  const lifetime = useRef<AbortController | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const reload = useCallback(async () => {
    const version = ++revision.current;
    if (unavailable) return;
    const current = () => version === revision.current && lifetime.current?.signal.aborted === false;
    await withWishlistLock(async () => {
      if (user) return mergeGuestWishlist(ids => ids.length ? loadWishlist(user, ids) : Promise.resolve([]), current, async () => {
        const account: string[] = [];
        while (current()) {
          const batch = await readSavedIds(user, account.at(-1));
          account.push(...batch);
          if (batch.length < savedBatchSize) return account;
        }
        throw new Error('Wishlist session changed');
      });
      return guestWishes().map(entry => entry.id);
    }).then(ids => {
      if (current()) setMembership(new Set(ids));
    }, () => {
      if (current()) setMembership('failed');
    });
  }, [user, unavailable]);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void reload();
    const storage = (event: StorageEvent) => { if (isWishStorageChange(event)) void reload(); };
    const visible = () => { if (document.visibilityState === 'visible') void reload(); };
    window.addEventListener('storage', storage);
    window.addEventListener('pageshow', visible);
    document.addEventListener('visibilitychange', visible);
    if (typeof BroadcastChannel !== 'undefined') {
      channel.current = new BroadcastChannel('foghorn-wishlist');
      channel.current.onmessage = visible;
    }
    return () => {
      controller.abort();
      window.removeEventListener('storage', storage);
      window.removeEventListener('pageshow', visible);
      document.removeEventListener('visibilitychange', visible);
      channel.current?.close();
      channel.current = null;
    };
  }, [reload]);
  async function change(id: string, present: boolean) {
    if (typeof membership === 'string') throw new Error('Wishlist unavailable');
    const version = ++revision.current;
    const signal = lifetime.current?.signal;
    const ids = await withWishlistLock(async () => {
      if (!signal || signal.aborted) throw new Error('Wishlist session changed');
      if (user) return setSavedProduct(user, id, locale, present);
      setGuestWish(id, present);
      return guestWishes().map(entry => entry.id);
    });
    if (!signal?.aborted && user) {
      // A bounded acknowledgement covers one item. Retain concurrent changes to other cards.
      setMembership(previous => {
        if (typeof previous === 'string') return previous;
        const next = new Set(previous);
        if (ids.includes(id)) next.add(id);
        else next.delete(id);
        return next;
      });
    } else if (version === revision.current && !signal?.aborted) setMembership(new Set(ids));
    if (ids.includes(id) !== present) throw new Error('Product unavailable');
    if (!signal?.aborted) toast(present ? 'success' : 'info', messages(present ? 'wishAdded' : 'wishRemoved'));
    if (user) channel.current?.postMessage('changed');
  }
  async function clear() {
    if (typeof membership === 'string') throw new Error('Wishlist unavailable');
    const version = ++revision.current;
    const signal = lifetime.current?.signal;
    await withWishlistLock(async () => {
      if (!signal || signal.aborted) throw new Error('Wishlist session changed');
      if (user) await clearSavedProducts(user);
      else for (const {key} of guestWishes()) localStorage.removeItem(key);
    });
    if (!signal?.aborted) toast('success', messages('wishCleared'));
    if (version === revision.current && !signal?.aborted) setMembership(new Set());
    if (user) channel.current?.postMessage('changed');
  }
  return <Context.Provider value={{membership, change, clear, retry: async () => { if (unavailable) await refresh(); else await reload(); }}}>{children}</Context.Provider>;
}

export function useWishlist() {
  const value = useContext(Context);
  if (!value) throw new Error('Missing wishlist provider');
  return value;
}
