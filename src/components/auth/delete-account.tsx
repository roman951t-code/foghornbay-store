'use client';

import {useToast} from '@/components/ui/toast';

import {useId, useRef, useState} from 'react';
import {FiUserX} from '@/components/ui/store-icons';
import {useLocale, useTranslations} from 'next-intl';
import {AuthRequestError, authRequest} from '@/lib/auth';
import {discardDeletedCartTransfers} from '@/lib/guest-cart';
import {useRouter} from '@/i18n/navigation';
import {Button} from '../ui/button';
import {Dialog, DialogClose, DialogContent, DialogTrigger} from '../ui/dialog';
import {useStoreSession} from './session-provider';

export function DeleteAccount({owner, onDeleted}: {owner: string; onDeleted: () => void}) {
  const t = useTranslations('Sidebar');
  const auth = useTranslations('Auth');
  const toast = useToast();
  const messages = useTranslations('Toast');
  const {refresh} = useStoreSession();
  const locale = useLocale();
  const router = useRouter();
  const description = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function confirm() {
    setBusy(true);
    setError('');
    try {
      await authRequest('/delete-store-account', locale, {owner});
      // Browser storage can be unavailable even after server-side erasure succeeds.
      void discardDeletedCartTransfers(owner).catch(() => {});
      setOpen(false);
      onDeleted();
      await refresh(true);
      toast('info', messages('accountDeleted'));
      router.replace('/');
    } catch (failure) {
      const message = failure instanceof AuthRequestError && failure.code === 'SESSION_NOT_FRESH' ? t('signInAgain') :
        failure instanceof AuthRequestError && failure.retryAfter ? auth('errors.rateLimited', {seconds: failure.retryAfter}) :
          auth('errors.deleteFailed');
      setError(message);
      toast('error', message, 'inline');
      await refresh();
    } finally {setBusy(false);}
  }
  return <Dialog open={open} onOpenChange={next => {if (!busy) {setOpen(next); setError('');}}}>
    <DialogTrigger asChild><Button variant="outline" className="sidebar-action sidebar-delete">
      <FiUserX className="size-5" aria-hidden="true" />{t('deleteAccount')}
    </Button></DialogTrigger>
    <DialogContent title={t('confirmTitle')} closeLabel={auth('close')} role="alertdialog" descriptionId={description}
      className="account-delete-dialog" onOpenAutoFocus={event => {event.preventDefault(); cancel.current?.focus();}}>
      <p id={description}>{t('confirmBody')}</p>
      {error && <p role="alert" className="mt-3">{error}</p>}
      <div className="account-delete-actions">
        <DialogClose asChild><Button ref={cancel} variant="cancel" disabled={busy}>{t('cancel')}</Button></DialogClose>
        <Button icon={busy ? 'wait' : 'deleteAccount'} className="account-delete-confirm" disabled={busy} onClick={() => void confirm()}>{busy ? auth('working') : t('deleteAccount')}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
