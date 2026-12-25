'use client';

import * as Primitive from '@radix-ui/react-dialog';
import {X} from 'lucide-react';
import {useRef, type ReactNode} from 'react';
import {Button} from './button';
import {cn} from '@/lib/utils';

export const Dialog = Primitive.Root;
export const DialogTrigger = Primitive.Trigger;
export const DialogClose = Primitive.Close;

export function DialogContent({title, closeLabel, children, className, bodyClassName, overlayClassName, preventOutsideDismiss, onOpenAutoFocus, onCloseAutoFocus, placement, headerContent, headerAction, footer, role, descriptionId}: {
  title: string; closeLabel: string; children: ReactNode; className?: string; bodyClassName?: string; overlayClassName?: string;
  preventOutsideDismiss?: boolean; role?: 'dialog' | 'alertdialog'; descriptionId?: string;
  placement?: 'start' | 'end'; headerContent?: ReactNode; headerAction?: ReactNode; footer?: ReactNode;
  onOpenAutoFocus?: (event: Event) => void; onCloseAutoFocus?: (event: Event) => void;
}) {
  const selectedFragment = useRef<HTMLAnchorElement | null>(null);
  return <Primitive.Portal>
    <Primitive.Overlay className={cn('store-overlay fixed inset-0 z-40 bg-black/55', overlayClassName)} />
    <Primitive.Content data-placement={placement} role={role ?? 'dialog'} aria-describedby={descriptionId} onOpenAutoFocus={onOpenAutoFocus}
      onPointerDownOutside={event => { if (preventOutsideDismiss) event.preventDefault(); }}
      onClickCapture={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        selectedFragment.current = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href*="#"]') : null;
      }}
      onCloseAutoFocus={event => {
        onCloseAutoFocus?.(event);
        if (event.defaultPrevented) return;
        // An in-page link hands focus to its heading. Other dismissals return to the opener.
        const target = selectedFragment.current?.href === window.location.href ? document.querySelector<HTMLElement>(':target') : null;
        selectedFragment.current = null;
        if (target) {
          event.preventDefault();
          target.focus({preventScroll: true});
        }
      }}
      className={cn('store-dialog fixed z-50 flex flex-col bg-surface text-foreground shadow-xl',
        placement === 'end' ? 'inset-y-0 end-0 h-dvh w-80 max-w-full border-s' :
        placement === 'start' ? 'store-menu-drawer inset-y-0 start-0 h-dvh w-80 max-w-full border-e' :
          'inset-0 m-auto h-fit max-h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-md rounded-md', className)}>
      <div className={cn('flex shrink-0 items-center justify-between gap-4 border-b px-gutter py-2',
        placement === 'start' && 'store-chrome min-h-header-row px-4')}>
        <Primitive.Title className={headerContent ? 'sr-only' : 'store-heading min-w-0 text-lead font-medium wrap-anywhere'}>{title}</Primitive.Title>
        {headerContent}
        {headerAction}
        <Primitive.Close asChild>
          <Button variant="icon" aria-label={closeLabel}><X className="size-control-icon" aria-hidden="true" /></Button>
        </Primitive.Close>
      </div>
      <div className={cn('min-h-0 overflow-y-auto overscroll-contain px-gutter py-4', bodyClassName)}>{children}</div>
      {footer}
    </Primitive.Content>
  </Primitive.Portal>;
}
