'use client';

import {useToast} from '@/components/ui/toast';

import {FaHeart, FiHeart} from '@/components/ui/store-icons';
import {RefreshCw} from 'lucide-react';
import {Spinner} from '@/components/ui/loading';
import {useState} from 'react';
import {useTranslations} from 'next-intl';
import {useWishlist} from './wishlist-provider';

export function CardWish({id, name, placement = 'card'}: {id: string; name: string; placement?: 'card' | 'detail'}) {
  const {membership, change, retry} = useWishlist();
  const t = useTranslations('ProductCard');
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const saved = typeof membership !== 'string' && membership.has(id);
  const label = t(membership === 'failed' ? 'retryWish' : saved ? 'unsave' : 'save', {name});
  async function click() {
    setBusy(true);
    setError(false);
    try {
      if (membership === 'failed') await retry();
      else await change(id, !saved);
    } catch { setError(true); toast('error', t('wishFailed'), 'inline'); }
    finally { setBusy(false); }
  }
  const Icon = membership === 'failed' ? RefreshCw : placement === 'detail' && saved ? FaHeart : FiHeart;
  return <>
    <button type="button" className={placement === 'card' ? 'card-wish card-control absolute end-2 top-2 z-10' : 'card-wish detail-wish'}
      aria-busy={busy} disabled={busy || membership === 'loading'}
      aria-label={label} title={placement === 'detail' ? label : undefined} aria-pressed={saved} onClick={click}>
      {busy ? <Spinner /> : <Icon aria-hidden="true" />}
      {placement === 'card' && <span className="card-action-caption" aria-hidden="true">
        {membership === 'failed' ? label : t(saved ? 'unsaveHint' : 'saveHint')}
      </span>}
    </button>
    {error && <p role="alert" className={placement === 'card' ? 'card-notice absolute end-2 top-16 z-10' : 'text-sm'}>{t('wishFailed')}</p>}
  </>;
}
