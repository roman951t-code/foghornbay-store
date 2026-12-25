'use client';

import {useToast} from '@/components/ui/toast';
import {useRef, useState} from 'react';
import {useTranslations} from 'next-intl';
import {cancelOrder} from '@/app/actions/cancel-order';
import {useStoreSession} from '@/components/auth/session-provider';
import {Button} from '@/components/ui/button';
import {useRouter} from '@/i18n/navigation';
import type {CancellationResult} from '@/lib/orders';

export function CancelControl({owner, id, eligible}: {owner: string; id: string; eligible: boolean}) {
  const t = useTranslations('Orders');
  const toast = useToast();
  const router = useRouter();
  const {refresh} = useStoreSession();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CancellationResult | null>(null);
  const lock = useRef(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const allowed = eligible && (!result || result === 'failed');

  async function confirm() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const outcome = await cancelOrder(owner, id);
      setResult(outcome);
      toast(outcome === 'cancelled' ? 'success' : outcome === 'failed' ? 'error' : 'warning',
        t(outcome === 'failed' ? 'cancelFailed' : outcome), 'inline');
      if (outcome === 'failed') return;
      setConfirming(false);
      container.current?.closest('details')?.querySelector('summary')?.focus();
      if (outcome === 'sessionChanged') await refresh(true);
      else router.refresh();
    } catch {setResult('failed'); toast('error', t('cancelFailed'), 'inline');}
    finally {lock.current = false; setBusy(false);}
  }

  if (!allowed && !result) return null;
  return <div className="order-cancel" ref={container}>
    {allowed && (confirming ? <div className="order-confirm">
      <p>{t('cancelPrompt')}</p><div>
        <Button icon="keepOrder" ref={keep} variant="cancel" disabled={busy} onClick={() => {
          setConfirming(false); setResult(null); requestAnimationFrame(() => trigger.current?.focus());
        }}>{t('keepOrder')}</Button>
        <Button icon="cancelOrder" disabled={busy} aria-busy={busy} onClick={() => void confirm()}>{t('confirmCancel')}</Button>
      </div></div> : <Button icon="cancelOrder" variant="cancel" ref={trigger} onClick={() => {
        setConfirming(true); requestAnimationFrame(() => keep.current?.focus());
      }}>{t('cancelOrder')}</Button>)}
    <p role="status">{result && t(result === 'failed' ? 'cancelFailed' : result)}</p>
  </div>;
}
