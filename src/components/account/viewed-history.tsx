'use client';

import {useToast} from '@/components/ui/toast';

import {useRef, useState} from 'react';
import {useTranslations} from 'next-intl';
import {clearHistory} from '@/app/actions/account-preferences';
import {AccountControl} from '@/components/auth/account-control';
import {useStoreSession} from '@/components/auth/session-provider';
import {ProductCard} from '@/components/catalog/product-card';
import {Button} from '@/components/ui/button';
import {Dialog, DialogClose, DialogContent, DialogTrigger} from '@/components/ui/dialog';
import type {StoreLocale} from '@/i18n/routing';
import type {CatalogProduct} from '@/lib/catalog-query';
import {AccountNavigation} from './account-navigation';
import {CabinetEmpty} from './cabinet-empty';
import {CabinetPagination} from './cabinet-pagination';
import './cabinet-collections.css';

type History = {hasHistory: boolean; products: CatalogProduct[]};
type Props = {owner: string | null; history: History | null; locale: StoreLocale; requestedPage: number; size: number};

export function ViewedHistory({owner, history, locale, requestedPage, size}: Props) {
  const t = useTranslations('Viewed');
  const list = useTranslations('Listing');
  const toast = useToast();
  const messages = useTranslations('Toast');
  const {session} = useStoreSession();
  const title = useRef<HTMLHeadingElement>(null);
  const cleared = useRef(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const own = owner && history && session.status === 'authenticated' && session.user.id === owner;
  const pages = Math.ceil((history?.products.length ?? 0) / size);
  const page = Math.min(requestedPage, Math.max(pages, 1));

  async function clear() {
    if (!owner) return;
    setBusy(true);
    setFailed(false);
    try {
      await clearHistory(owner);
      toast('success', messages('historyCleared'));
      cleared.current = true;
      setConfirm(false);
    } catch { setFailed(true); toast('error', t('failed'), 'inline'); }
    finally { setBusy(false); }
  }

  return <article className="cabinet-collection viewed-history">
    <h1 ref={title} tabIndex={-1} className={own ? 'sr-only' : 'text-page-title'}>{t('title')}</h1>
    {own ? <>
      <AccountNavigation current="viewed" />
      <Dialog open={confirm} onOpenChange={open => {
        if (busy) return;
        cleared.current = false;
        setConfirm(open);
        setFailed(false);
      }}>
        {history.hasHistory && <DialogTrigger asChild>
          <Button icon="delete" variant="outline" className="viewed-clear">{t('clear')}</Button>
        </DialogTrigger>}
        <DialogContent role="alertdialog" title={t('confirm')} closeLabel={t('cancel')} onCloseAutoFocus={event => {
          if (cleared.current) {event.preventDefault(); title.current?.focus();}
        }}>
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild><Button variant="cancel" disabled={busy}>{t('cancel')}</Button></DialogClose>
            <Button icon="delete" disabled={busy} aria-busy={busy} onClick={clear}>{t('clear')}</Button>
          </div>
          {failed && <p role="alert">{t('failed')}</p>}
        </DialogContent>
      </Dialog>
      {history.products.length ? <>
        <ul className="cabinet-products">
          {history.products.slice((page - 1) * size, page * size).map(product =>
            <li key={product.id}><ProductCard product={product} locale={locale} /></li>)}
        </ul>
        <CabinetPagination label={list('pagination')} page={page} pages={pages} size={size} />
      </> : <CabinetEmpty tab="viewed" title={t('empty')} />}
    </> : <section className="profile-panel grid justify-items-start gap-3"><p>{t('signIn')}</p><AccountControl checkout /></section>}
  </article>;
}
