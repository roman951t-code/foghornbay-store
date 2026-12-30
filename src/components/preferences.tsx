'use client';

import {Check, ChevronDown, Moon, Sun} from 'lucide-react';
import {useSearchParams} from 'next/navigation';
import {useLocale, useTranslations} from 'next-intl';
import {useTheme} from 'next-themes';
import {Suspense, useEffect, useId, useRef, useState, useSyncExternalStore, type ComponentProps} from 'react';
import {getPathname, usePathname} from '@/i18n/navigation';
import {Button} from '@/components/ui/button';
import {routing, type StoreLocale} from '@/i18n/routing';

function subscribeToHash(notify: () => void) {
  window.addEventListener('hashchange', notify);
  window.addEventListener('popstate', notify);
  return () => {
    window.removeEventListener('hashchange', notify);
    window.removeEventListener('popstate', notify);
  };
}

const currentHash = () => window.location.hash;
const serverHash = () => '';

function LanguageLinkWithLocation({href, ...props}: ComponentProps<'a'> & {href: string}) {
  const search = useSearchParams().toString();
  const hash = useSyncExternalStore(subscribeToHash, currentHash, serverHash);
  // A document navigation applies the new root locale and carries the fragment exactly once.
  return <a {...props} href={href + (search ? '?' + search : '') + hash} />;
}

type LanguageLabels = Record<StoreLocale, string>;

function LanguageName({locale, labels}: {locale: StoreLocale; labels: LanguageLabels}) {
  return <>
    <svg width="20" height="14" viewBox="0 0 20 14" aria-hidden="true" className="shrink-0 rounded-[2px]">
      {locale === 'uk' ? <>
        <path fill="#005bbb" d="M0 0h20v7H0z" />
        <path fill="#ffd500" d="M0 7h20v7H0z" />
      </> : <>
        <path fill="#012169" d="M0 0h20v14H0z" />
        <path stroke="white" strokeWidth="3" d="M0 0l20 14M20 0L0 14" />
        <path fill="#c8102e" d="M0 0l10 7H8L0 1.4zM20 0L10 7H8l10-7zM20 14L10 7h2l8 5.6zM0 14l10-7h2L2 14z" />
        <path stroke="white" strokeWidth="5" d="M10 0v14M0 7h20" />
        <path stroke="#c8102e" strokeWidth="3" d="M10 0v14M0 7h20" />
      </>}
    </svg>
    <span lang={locale}>{labels[locale]}</span>
  </>;
}

function LanguagePicker({href, labels}: {href: string; labels: LanguageLabels}) {
  const t = useTranslations('Home');
  const locale = useLocale() as StoreLocale;
  const id = useId();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  function dismiss() {
    setOpen(false);
    trigger.current?.focus();
  }

  return <div className="header-language" ref={root}
    onBlur={event => {if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);}}
    onKeyDown={event => {
      if (event.key === 'Escape' && open) {event.preventDefault(); dismiss(); return;}
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      const choices = root.current!.querySelectorAll<HTMLElement>('.language-options > *');
      const index = Array.from(choices).indexOf(document.activeElement as HTMLElement);
      const next = event.key === 'ArrowDown' ? (index + 1) % choices.length : index <= 0 ? choices.length - 1 : index - 1;
      setOpen(true);
      requestAnimationFrame(() => choices[next].focus());
    }}>
    <button type="button" className="language-trigger" ref={trigger} aria-expanded={open} aria-controls={id}
      aria-label={t('chooseLanguage') + ', ' + t('languageShort')} onClick={() => setOpen(!open)}>
      <span className="language-value">
        <LanguageName locale={locale} labels={labels} />
        <ChevronDown aria-hidden="true" className="ms-auto size-4 text-muted-foreground" />
      </span>
    </button>
    <div id={id} hidden={!open} className="language-options">
      {routing.locales.map(code => {
        const name = <LanguageName locale={code} labels={labels} />;
        if (code === locale) return <button key={code} type="button" aria-current="true" onClick={dismiss}>
          {name}<Check aria-hidden="true" className="ms-auto size-4" />
        </button>;
        const link = {href: getPathname({href, locale: code}), hrefLang: code, 'aria-label': t('language'), children: name};
        return <Suspense key={code} fallback={<a {...link} />}><LanguageLinkWithLocation {...link} /></Suspense>;
      })}
    </div>
  </div>;
}

export function Preferences({alternateHref, labels}: {alternateHref?: string | null; labels: LanguageLabels}) {
  const t = useTranslations('Home');
  const pathname = usePathname();
  const languageHref = alternateHref === undefined ? pathname : alternateHref;
  const {setTheme} = useTheme();

  return <>
    {languageHref && <LanguagePicker key={languageHref} href={languageHref} labels={labels} />}
    <Button variant="icon" className="header-theme border-0" onClick={() => setTheme(document.documentElement.classList.contains('dark') ? 'light' : 'dark')}>
      <span className="hidden dark:block">
        <Moon className="size-5" aria-hidden="true" />
        <span className="sr-only">{t('switchToLight')}</span>
      </span>
      <span className="dark:hidden">
        <Sun className="size-5" aria-hidden="true" />
        <span className="sr-only">{t('switchToDark')}</span>
      </span>
    </Button>
  </>;
}
