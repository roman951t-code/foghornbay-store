'use client';

import {createContext, useCallback, useContext, useEffect, useEffectEvent, useRef, useState, type ReactNode} from 'react';
import {useLocale} from 'next-intl';
import {useRouter} from '@/i18n/navigation';
import {readDocumentSession} from '@/app/actions/store-auth';
import {discardOtherReorders} from '@/lib/reorder-attempt';
import {discardOtherCheckout} from '@/lib/checkout-session';
import {canSkipSessionCheck} from '@/lib/session-return';
import {authRequest, sessionFromResponse, type AuthFeatures, type StoreSession} from '@/lib/auth';

type SessionContextValue = {
  session: StoreSession; checking: boolean; features: AuthFeatures;
  refresh: (changed?: boolean) => Promise<StoreSession>;
};
const SessionContext = createContext<SessionContextValue | null>(null);

const unresolved: StoreSession = {status: 'unavailable'};
const disabledFeatures: AuthFeatures = {google: false, hosted: true, localEmail: false};

export function SessionProvider({initialSession, features, children}: {
  initialSession?: StoreSession; features?: AuthFeatures; children: ReactNode;
}) {
  const locale = useLocale();
  const router = useRouter();
  const [session, setSession] = useState(initialSession ?? unresolved);
  const [documentFeatures, setDocumentFeatures] = useState(disabledFeatures);
  const [previous, setPrevious] = useState(initialSession);
  const [checking, setChecking] = useState(!initialSession);
  const pending = useRef<Promise<StoreSession> | null>(null);
  const checkedAt = useRef<number | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  if (initialSession !== previous) { setPrevious(initialSession); setSession(initialSession ?? unresolved); }

  const refresh = useCallback(async (changed: boolean | 'external' = false) => {
    // Changes in this tab or another must not reuse a read started before the change.
    while (pending.current) {
      if (!changed) return pending.current;
      await pending.current;
    }
    setChecking(true);
    const request = (async () => {
      let next: StoreSession;
      try {
        if (features) next = sessionFromResponse(await authRequest('/get-session', locale));
        else {
          const auth = await readDocumentSession();
          setDocumentFeatures(auth.features);
          next = auth.session;
        }
      }
      catch { next = {status: 'unavailable'}; }
      checkedAt.current = next.status === 'unavailable' ? null : Date.now();
      setSession(next);
      setChecking(false);
      pending.current = null;
      return next;
    })();
    pending.current = request;
    const next = await request;
    if (changed === true) channel.current?.postMessage('changed');
    if (changed) router.refresh();
    return next;
  }, [locale, router, features]);

  const checkOnReturn = useEffectEvent(() => {
    if (document.visibilityState !== 'visible') return;
    // Without cross-tab notifications a sign-out could otherwise go unnoticed.
    if (channel.current && canSkipSessionCheck(session, checkedAt.current, Date.now(), window.location.pathname)) return;
    void refresh();
  });

  useEffect(() => {
    if (!initialSession) void refresh();
    else if (initialSession.status !== 'unavailable') checkedAt.current ??= Date.now();
    const onFocus = () => checkOnReturn();
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) void refresh(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    window.addEventListener('pageshow', onPageShow);
    if ('BroadcastChannel' in window) {
      const updates = new BroadcastChannel('foghorn-session');
      channel.current = updates;
      updates.onmessage = () => { void refresh('external'); };
    }
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
      window.removeEventListener('pageshow', onPageShow);
      channel.current?.close(); channel.current = null;
    };
  }, [refresh, router, initialSession]);

  const owner = session.status === 'authenticated' ? session.user.id : null;
  useEffect(() => {
    if (session.status === 'unavailable') return;
    discardOtherCheckout(owner);
    discardOtherReorders(owner);
  }, [session.status, owner]);

  const expiry = session.status === 'authenticated' ? session.expiresAt : null;
  useEffect(() => {
    if (!expiry) return;
    const timeout = window.setTimeout(() => void refresh(), Math.min(2_147_483_647, Math.max(0, Date.parse(expiry) - Date.now())));
    return () => window.clearTimeout(timeout);
  }, [expiry, refresh]);

  return <SessionContext.Provider value={{session, checking, features: features ?? documentFeatures, refresh}}>{children}</SessionContext.Provider>;
}

export function useStoreSession() {
  const context = useContext(SessionContext);
  if (!context) throw new Error('The storefront requires SessionProvider.');
  return context;
}
