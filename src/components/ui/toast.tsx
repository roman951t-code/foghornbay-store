'use client';

import {createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode} from 'react';
import {FiInfo} from '@/components/ui/store-icons';
import {CircleAlert, CircleCheck, TriangleAlert, X} from 'lucide-react';
import {useTranslations} from 'next-intl';
import './toast.css';

const icons = {success: CircleCheck, info: FiInfo, warning: TriangleAlert, error: CircleAlert};
type Kind = keyof typeof icons;
type Show = (kind: Kind, message: string, announced?: 'inline') => void;
type Notice = {kind: Kind; message: string; inline: boolean};
const ToastContext = createContext<Show | null>(null);

export function useToast() {
  const show = useContext(ToastContext);
  if (!show) throw new Error('ToastProvider is missing');
  return show;
}

export function ToastProvider({children}: {children: ReactNode}) {
  const t = useTranslations('Toast');
  const [notice, setNotice] = useState<Notice | null>(null);
  const region = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  const show = useCallback<Show>((kind, message, announced) => {
    if (message) setNotice({kind, message, inline: announced === 'inline'});
  }, []);

  useEffect(() => {
    const container = region.current;
    if (!notice || !container) return;
    const button = close.current;
    let remaining = 5000;
    let started = 0;
    let timer: number | undefined;
    function sync() {
      if (timer !== undefined) {
        window.clearTimeout(timer);
        remaining -= performance.now() - started;
        timer = undefined;
      }
      if (document.hidden || container?.ariaHidden === 'true' || document.activeElement === button) return;
      started = performance.now();
      timer = window.setTimeout(() => setNotice(current => current === notice ? null : current), remaining);
    }
    const visibility = new MutationObserver(sync);
    visibility.observe(container, {attributes: true, attributeFilter: ['aria-hidden']});
    sync();
    document.addEventListener('visibilitychange', sync);
    button?.addEventListener('focus', sync);
    button?.addEventListener('blur', sync);
    return () => {
      window.clearTimeout(timer);
      visibility.disconnect();
      document.removeEventListener('visibilitychange', sync);
      button?.removeEventListener('focus', sync);
      button?.removeEventListener('blur', sync);
    };
  }, [notice]);

  function dismiss() {
    if (document.activeElement === close.current) previous.current?.focus({preventScroll: true});
    setNotice(null);
  }

  const Icon = notice && icons[notice.kind];
  return <ToastContext.Provider value={show}>
    {children}
    <div ref={region} className="store-toast" data-kind={notice?.kind}>
      {Icon && <Icon aria-hidden="true" />}
      <div>
        {/* Keep announcements mounted. Existing inline live regions speak their own results. */}
        <div role="status" aria-atomic="true">{notice && !notice.inline && notice.kind !== 'error' &&
          <><span className="sr-only">{t(notice.kind)}. </span>{notice.message}</>}</div>
        <div role="alert" aria-atomic="true">{notice && !notice.inline && notice.kind === 'error' &&
          <><span className="sr-only">{t('error')}. </span>{notice.message}</>}</div>
        {notice?.inline && <span aria-hidden="true">{notice.message}</span>}
      </div>
      {notice && <button type="button" aria-label={t('dismiss')} ref={close}
        onFocus={event => {previous.current = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null;}}
        onClick={dismiss} onKeyDown={event => {if (event.key === 'Escape') dismiss();}}>
        <X aria-hidden="true" />
      </button>}
    </div>
  </ToastContext.Provider>;
}
