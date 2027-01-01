'use client';

import {ButtonIcon} from '@/components/ui/button';
import {useEffect, useId, useRef, useState, Suspense, type KeyboardEvent, type ReactNode} from 'react';
import {Spinner} from './ui/loading';
import {StorefrontImage} from '@/components/ui/store-image';
import {useSearchParams} from 'next/navigation';
import {useLocale, useTranslations} from 'next-intl';
import {FiSearch, IoIosArrowDown, IoPricetagsOutline, TbCategory2} from '@/components/ui/store-icons';
import {ArrowRight, Clock3, X} from 'lucide-react';
import {getPathname, usePathname} from '@/i18n/navigation';
import type {StoreLocale} from '@/i18n/routing';
import {maxSearchLength, minSuggestionLength, normalizeSearch, type SearchOption, type SearchSuggestions} from '@/lib/catalog-query';
import {onCatalogReturn} from '@/lib/catalog-return';
import {clearSuggestionCache, loadSuggestions} from '@/lib/catalog-cache';
import {clearSearchHistory, readSearchHistory, rememberSearch} from '@/lib/search-history';
import './header-search.css';

type Reply = {key: string; data: SearchSuggestions | null};
type Choice = SearchOption & {term?: string; image?: string | null; category?: SearchOption | null};
type Group = {kind: 'products' | 'categories' | 'recent' | 'all'; options: Choice[]};

// Multiple products can lead to the same category. Keep each keyboard target distinct.
const categoryKey = (product: SearchOption) => 'category:' + product.href;

function Thumbnail({src}: {src: string | null}) {
  const [failed, setFailed] = useState(false);
  return <span className="suggestion-photo" aria-hidden="true">
    {src && !failed ? <StorefrontImage src={src} alt="" width={40} height={40} onError={() => setFailed(true)} /> : <IoPricetagsOutline />}
  </span>;
}

export function SearchSubmit({label, disabled, busy}: {label: string; disabled?: boolean; busy?: boolean}) {
  return <button type="submit" aria-label={label} disabled={disabled || busy}
    className="search-submit grid shrink-0 place-items-center bg-primary text-primary-foreground hover:brightness-95">
    {busy ? <Spinner /> : <FiSearch aria-hidden="true" className="size-5" />}
  </button>;
}

function SearchBox({initialQuery, intent}: {initialQuery: string; intent?: ReactNode}) {
  const locale = useLocale() as StoreLocale;
  const t = useTranslations('Search');
  const listId = useId();
  const field = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [value, setValue] = useState(initialQuery);
  const [open, setOpen] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [active, setActive] = useState('');
  const [recent, setRecent] = useState<string[]>([]);
  const [retry, setRetry] = useState(0);
  const [reply, setReply] = useState<Reply | null>(null);
  const query = normalizeSearch(value);
  const searching = query.length >= minSuggestionLength;
  const key = JSON.stringify([locale, query, retry]);
  const response = reply?.key === key ? reply.data : undefined;
  const hasHistory = !query && recent.length > 0;
  const expanded = open && (searching || hasHistory || showHint);

  useEffect(() => {
    if (open && searching) return onCatalogReturn(() => setRetry(n => n + 1));
  }, [open, searching]);

  useEffect(() => {
    if (!open || !searching) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const data = await loadSuggestions(locale, query, controller.signal);
        if (!controller.signal.aborted) setReply({key, data});
      } catch {
        if (!controller.signal.aborted) setReply({key, data: null});
      }
    }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [key, locale, open, query, searching]);

  function close() { setOpen(false); setReply(null); setShowHint(false); setActive(''); }
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !form.current?.contains(event.target)) close();
    }
    function refreshHistory() { setRecent(readSearchHistory(locale)); }
    document.addEventListener('pointerdown', outside);
    window.addEventListener('storage', refreshHistory);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('storage', refreshHistory);
    };
  }, [open, locale]);

  const catalog = getPathname({locale, href: '/catalog'});
  const resultsHref = (term: string) => catalog + '?' + new URLSearchParams({q: term});
  const localize = (item: SearchOption) => ({name: item.name, href: getPathname({locale, href: item.href})});
  const groups: Group[] = [];
  if (searching) {
    if (response?.products.length) groups.push({kind: 'products', options: response.products.map(item => ({
      ...localize(item), image: item.image, category: item.category && localize(item.category)
    }))});
    if (response?.categories.length) groups.push({kind: 'categories', options: response.categories.map(localize)});
    groups.push({kind: 'all', options: [{name: t('all'), href: resultsHref(query), term: query}]});
  } else if (hasHistory) {
    groups.push({kind: 'recent', options: recent.map(term => ({name: term, href: resultsHref(term), term}))});
  }
  const keys = groups.flatMap(group => group.options.flatMap(item =>
    item.category ? [item.href, categoryKey(item)] : [item.href]));
  const index = expanded ? keys.indexOf(active) : -1;
  const optionId = (i: number) => listId + '-' + i;
  function optionProps(item: Choice, key = item.href) {
    return {
      id: optionId(keys.indexOf(key)), role: 'option', 'aria-label': item.name, 'aria-selected': active === key,
      href: item.href, tabIndex: -1,
      onClick() {if (item.term) rememberSearch(locale, item.term); close();}
    };
  }
  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && index >= 0) {
      event.preventDefault(); document.getElementById(optionId(index))?.click(); return;
    }
    if (!keys.length || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    setOpen(true);
    const next = event.key === 'ArrowDown' ? (index + 1) % keys.length : (index <= 0 ? keys.length : index) - 1;
    setActive(keys[next]);
    requestAnimationFrame(() => document.getElementById(optionId(next))?.scrollIntoView({block: 'nearest'}));
  }
  const status = !expanded || hasHistory ? '' : !searching ? t('hint', {count: minSuggestionLength}) : response === undefined ? t('loading') : response === null ? t('error') :
    response.products.length + response.categories.length === 0 ? t('empty') : t('count', {count: response.products.length + response.categories.length});

  return <form ref={form} role="search" action={catalog} method="get" aria-label={t('label')}
    className="store-search relative flex min-w-0 flex-1 items-center text-foreground"
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) close(); }}
    onKeyDown={event => {
      if (event.key === 'Escape' && open && !event.nativeEvent.isComposing) {
        event.preventDefault(); field.current?.focus(); close();
      }
    }}
    onSubmit={event => {
      if (!query) { event.preventDefault(); field.current?.focus(); return; }
      rememberSearch(locale, query); close();
      if (value !== query) { event.preventDefault(); window.location.assign(resultsHref(query)); }
    }}>
    <div className="search-field flex min-w-0 flex-1 items-center">
      <input ref={field} role="combobox" aria-label={t('label')} aria-autocomplete="list" aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined} aria-activedescendant={index < 0 ? undefined : optionId(index)}
        name="q" type="text" inputMode="search" enterKeyHint="search" autoComplete="off" maxLength={maxSearchLength}
        placeholder={t('placeholder')} value={value}
        className="h-full min-w-0 flex-1 bg-transparent ps-3 text-base min-[1200px]:text-[.9375rem]"
        onFocus={() => {setRecent(readSearchHistory(locale)); setOpen(true);}}
        onClick={() => setOpen(true)} onKeyDown={onKey}
        onChange={event => {
          if (normalizeSearch(event.target.value) !== query) setReply(null);
          setValue(event.target.value); setActive(''); setShowHint(false); setOpen(true);
        }} />
      {value && <button type="button" aria-label={t('clearInput')} className="search-action"
        onClick={() => {setValue(''); setReply(null); setActive(''); setShowHint(false); field.current?.focus(); setOpen(true);}}><X aria-hidden="true" className="size-4" /></button>}
      {intent}
      <button type="button" className="search-action" aria-label={t('suggestions')} aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined} onMouseDown={event => event.preventDefault()}
        onClick={() => {
          field.current?.focus();
          if (expanded) close();
          else {setRecent(readSearchHistory(locale)); setShowHint(true); setOpen(true);}
        }}>
        <IoIosArrowDown aria-hidden="true" className="size-4" />
      </button>
    </div>
    <SearchSubmit label={t('submit')} />
    <span className="sr-only" role="status">{status}</span>
    {expanded && <div className="search-suggestions">
      {!hasHistory && (!response || (!response.products.length && !response.categories.length)) &&
        <p aria-hidden="true" className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground">
          {searching && response === undefined && <Spinner />}{status}
        </p>}
      <div role="listbox" id={listId} aria-label={t('suggestions')}>
        {groups.map(group => <div key={group.kind} role={group.kind === 'all' ? 'presentation' : 'group'} aria-label={group.kind === 'all' ? undefined : t(group.kind)}
          className={'suggestion-group suggestions-' + group.kind}>
          {group.kind !== 'all' && <div aria-hidden="true" className="suggestion-heading">
            {group.kind === 'products' ? <IoPricetagsOutline /> : group.kind === 'categories' ? <TbCategory2 /> : <Clock3 />}
            {t(group.kind)}
          </div>}
          {group.options.map(option => {
            if (group.kind === 'products') {
              const {name} = option;
              const start = name.toLocaleLowerCase(locale).indexOf(query.toLocaleLowerCase(locale));
              const end = start + query.length;
              const hint = start < 0 ? t('descriptionMatch') : undefined;
              return <div key={option.href} role="presentation" className="suggestion-row">
                <a {...optionProps(option)} className="suggestion" aria-description={hint}>
                  <Thumbnail key={option.image} src={option.image ?? null} />
                  <span className="suggestion-label">{hint
                    ? <>{name}<span className="suggestion-match">{hint}</span></>
                    : <>{name.slice(0, start)}<mark>{name.slice(start, end)}</mark>{name.slice(end)}</>}</span>
                </a>
                {option.category && <a {...optionProps(option.category, categoryKey(option))} className="suggestion suggestion-category">
                  {option.category.name}
                </a>}
              </div>;
            }
            return <a key={option.href} {...optionProps(option)} className="suggestion">
              {group.kind === 'categories' && <FiSearch aria-hidden="true" className="size-4 shrink-0" />}
              <span className="suggestion-label">{option.name}</span>
              {group.kind === 'all' && <ArrowRight aria-hidden="true" className="size-4" />}
            </a>;
          })}
        </div>)}
      </div>
      {searching && response === null && <button type="button" className="suggestion-action"
        onClick={() => {field.current?.focus(); setRetry(n => n + 1);}}><ButtonIcon action="retry" />{t('retry')}</button>}
      {hasHistory && <button type="button" className="suggestion-action"
        onClick={() => {field.current?.focus(); clearSearchHistory(locale); clearSuggestionCache(); setRecent([]); setShowHint(false); setActive('');}}><ButtonIcon action="delete" />{t('clearHistory')}</button>}
    </div>}
  </form>;
}

function SearchAtLocation({intent}: {intent?: ReactNode}) {
  const pathname = usePathname();
  const params = useSearchParams();
  const query = pathname === '/catalog' ? normalizeSearch(params.get('q') ?? '') : '';
  return <SearchBox key={pathname + '?' + query} initialQuery={query} intent={intent} />;
}

export function HeaderSearch({intent}: {intent?: ReactNode}) {
  return <Suspense fallback={<SearchBox initialQuery="" intent={intent} />}><SearchAtLocation intent={intent} /></Suspense>;
}
