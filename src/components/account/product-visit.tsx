'use client';

import {useEffect, useRef} from 'react';
import {trackVisit} from '@/app/actions/account-preferences';
import {useStoreSession} from '@/components/auth/session-provider';
import type {StoreLocale} from '@/i18n/routing';

export function ProductVisit({owner, productId, locale}: {owner: string | null; productId: string; locale: StoreLocale}) {
  const {session} = useStoreSession();
  const recorded = useRef<string | null>(null);
  const signedIn = session.status === 'authenticated' && session.user.id === owner;
  useEffect(() => {
    if (!owner || !signedIn) return;
    const visit = owner + '/' + productId;
    const record = () => {
      if (document.visibilityState !== 'visible' || recorded.current === visit) return;
      recorded.current = visit;
      void trackVisit(owner, productId, locale).catch(() => {
        if (recorded.current === visit) recorded.current = null;
      });
    };
    record();
    document.addEventListener('visibilitychange', record);
    return () => document.removeEventListener('visibilitychange', record);
  }, [owner, signedIn, productId, locale]);
  return null;
}
