'use client';

import {useRef, useState} from 'react';
import {FiShoppingCart} from '@/components/ui/store-icons';
import {useLocale, useTranslations} from 'next-intl';
import type {StoreLocale} from '@/i18n/routing';
import {CartContent} from './cart/cart-content';
import {useCartMembership} from './catalog/product-cart-provider';
import {Button} from './ui/button';
import {Dialog, DialogContent, DialogTrigger} from './ui/dialog';

export function HeaderCart() {
  const locale = useLocale() as StoreLocale;
  const t = useTranslations('Cart');
  const {cart, reorderDialog, dismissReorder} = useCartMembership();
  const [open, setOpen] = useState(false);
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const count = typeof cart === 'string' ? null : cart.lines.reduce((sum, line) => sum + line.quantity, 0);
  const label = count === null ? t('title') : t('headerCount', {count});
  return <Dialog open={open || !!reorderDialog} onOpenChange={next => {
    setOpen(next);
    if (!next) dismissReorder();
  }}>
    <DialogTrigger asChild>
      <Button variant="icon" title={label} className="header-cart relative shrink-0 border-0">
        <FiShoppingCart aria-hidden="true" className="size-control-icon" />
        {count !== null && count > 0 && <span aria-hidden="true"
          className="pointer-events-none absolute end-0.5 top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-caption leading-none font-semibold tabular-nums text-primary-foreground">
          {count > 99 ? '99+' : count}
        </span>}
        <span aria-live="polite" aria-atomic="true" className="sr-only">{label}</span>
      </Button>
    </DialogTrigger>
    <DialogContent title={t('title')} closeLabel={t('close')}
      onOpenAutoFocus={() => { returnFocus.current = reorderDialog?.opener ?? null; }}
      onCloseAutoFocus={event => {
        const opener = returnFocus.current;
        returnFocus.current = null;
        if (opener?.isConnected && !opener.disabled) {
          event.preventDefault();
          opener.focus({preventScroll: true});
        }
      }}
      className={'cart-modal ' + (count === 0 ? 'max-w-lg' : 'max-w-2xl sm:w-[calc(100%-2rem)]')}
      overlayClassName="bg-black/35 dark:bg-black/55">
      {reorderDialog && reorderDialog.warnings.length > 0 && <div role="alert" className="cart-alert">
        {reorderDialog.warnings.map(warning => <p key={warning}>{warning}</p>)}
      </div>}
      <CartContent locale={locale} surface="dialog" />
    </DialogContent>
  </Dialog>;
}
