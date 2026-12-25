'use client';

import {useToast} from '@/components/ui/toast';
import {useEffect, useRef, useState} from 'react';
import {BsArrowRepeat} from '@/components/ui/store-icons';
import {useTranslations} from 'next-intl';
import {reorderItems} from '@/app/actions/reorder';
import {useStoreSession} from '@/components/auth/session-provider';
import {useCartMembership} from '@/components/catalog/product-cart-provider';
import {Button} from '@/components/ui/button';
import {startReorder, finishReorder} from '@/lib/reorder-attempt';
import type {StoreLocale} from '@/i18n/routing';
import type {ReorderResult} from '@/lib/orders';

export function ReorderControl({owner, locale, id}: {owner: string; locale: StoreLocale; id: string}) {
  const t = useTranslations('Orders');
  const toast = useToast();
  const {refresh} = useStoreSession();
  const {cart, showReorderedCart} = useCartMembership();
  const [error, setError] = useState<Exclude<ReorderResult['status'], 'applied'> | 'storage' | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const active = useRef(false);
  useEffect(() => {active.current = true; return () => {active.current = false;};}, []);
  async function add(opener: HTMLButtonElement) {
    if (locked.current || cart === 'loading') return;
    locked.current = true; setBusy(true);
    try {
      let attempt: {key: string; locale: StoreLocale};
      try {
        attempt = startReorder(owner, id, locale);
        setError(null);
      } catch { setError('storage'); toast('error', t('storage'), 'inline'); return; }
      const response = await reorderItems(owner, attempt.locale, id, attempt.key);
      if (!active.current) return;
      if (response.status === 'applied') {
        const warnings = response.lines.flatMap(line => line.reason === 'available' ? [] : [
          [line.sku, t('applied', {added: line.added, requested: line.requested}), t(line.reason)].join(' · ')
        ]);
        showReorderedCart({opener, warnings});
      } else {
        setError(response.status);
        toast(response.status === 'failed' ? 'error' : 'warning', t(response.status), 'inline');
      }
      if (response.status === 'sessionChanged') await refresh();
      if (response.status !== 'failed') finishReorder(owner, id);
    } catch { if (active.current) {setError('failed'); toast('error', t('failed'), 'inline');} }
    finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  }
  return <section className="order-reorder" aria-label={t('reorder')}>
    <div className="order-actions"><span id={'reorder-help-' + id} className="sr-only">{t('reorderHelp')}</span>
      <Button aria-busy={busy} aria-haspopup="dialog" aria-describedby={'reorder-help-' + id}
        disabled={busy} aria-disabled={busy || cart === 'loading'} onClick={event => void add(event.currentTarget)}>
        <BsArrowRepeat size={18} aria-hidden="true" />
        {t(busy ? 'adding' : error === 'failed' ? 'retry' : 'reorder')}
      </Button>
    </div>
    <div role="status">{error && <p>{t(error)}</p>}</div>
  </section>;
}
