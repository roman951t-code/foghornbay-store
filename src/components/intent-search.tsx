'use client';

import {useEffect, useId, useRef, useState, type FormEvent} from 'react';
import {useLocale, useTranslations} from 'next-intl';
import {ArrowUpLeft, ChevronRight, Headphones, LampDesk, Mic, SearchX, ShieldCheck, Sparkles, X} from 'lucide-react';
import {storePath, type StoreLocale} from '@/i18n/routing';
import {formatMoney} from '@/i18n/format';
import {maxSearchLength, minSuggestionLength, type IntentResults} from '@/lib/catalog-query';
import {onCatalogReturn} from '@/lib/catalog-return';
import {SearchSubmit} from './header-search';
import {Dialog, DialogContent, DialogTrigger} from './ui/dialog';
import {StorefrontImage} from './ui/store-image';
import './intent-search.css';

type Copy = typeof import('../../messages/en.json').IntentSearch;

export function IntentSearch({copy, cloudflare}: {copy: Copy; cloudflare: boolean}) {
  const locale = useLocale() as StoreLocale;
  const t = useTranslations('Search');
  const store = useTranslations('Store');
  const notice = useId();
  const fieldId = useId();
  const counterId = useId();
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [query, setQuery] = useState('');
  const term = query.trim();
  const [hideTip, setHideTip] = useState(false);
  const [reply, setReply] = useState<IntentResults | 'loading' | 'error' | null>(null);
  useEffect(() => {
    // Results contain volatile offers. Preserve the text but never replay an AI request.
    const stop = onCatalogReturn(() => {
      pending.current?.abort();
      setReply(null);
    });
    return () => { stop(); pending.current?.abort(); };
  }, []);

  function edit(text: string) {
    pending.current?.abort();
    setQuery(text);
    setReply(null);
  }

  function fill(text: string) {
    edit(text);
    input.current?.focus();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // The portal still bubbles through the classic search form in the React tree.
    event.stopPropagation();
    if (term.length < minSuggestionLength) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setReply('loading');
    const timer = window.setTimeout(() => {
      if (!controller.signal.aborted) { controller.abort(); setReply('error'); }
    }, 10000);
    try {
      const response = await fetch('/api/catalog/search', {
        method: 'POST', signal: controller.signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
        headers: {'Content-Type': 'application/json'}, body: JSON.stringify({locale, query: term, mode: cloudflare ? 'cloudflare' : 'fixture'})
      });
      if (!response.ok) throw new Error();
      const result: IntentResults = await response.json();
      if (!Array.isArray(result?.products)) throw new Error();
      if (!controller.signal.aborted) setReply(result);
    } catch {
      if (!controller.signal.aborted) setReply('error');
    } finally {
      window.clearTimeout(timer);
    }
  }

  const result = reply && typeof reply === 'object' ? reply : null;
  const examples = [[copy.record, Mic], [copy.light, LampDesk], [copy.listen, Headphones]] as const;
  return <Dialog onOpenChange={open => {if (!open) edit(''); else setHideTip(true);}}>
    <DialogTrigger asChild>
      <button className="search-action intent-trigger" type="button" aria-label={copy.title}
        onPointerEnter={() => setHideTip(false)} onFocus={() => setHideTip(false)}
        onKeyDown={event => {if (event.key === 'Escape') setHideTip(true);}}>
        <Sparkles size={19} aria-hidden="true" />
        {!hideTip && <span className="card-action-caption" aria-hidden="true">{copy.title}</span>}
      </button>
    </DialogTrigger>
    <DialogContent title={copy.title} closeLabel={store('close')} className="intent-dialog" descriptionId={notice}
      headerContent={<div className="intent-heading" aria-hidden="true"><Sparkles size={22} />{copy.title}</div>}
      bodyClassName="intent-body" onOpenAutoFocus={event => {event.preventDefault(); input.current?.focus();}}>
      <form onSubmit={submit}>
        <label htmlFor={fieldId}>{copy.label}</label>
        <div className="intent-controls">
          <div className="search-field intent-field">
            <input ref={input} id={fieldId} value={query} onChange={event => edit(event.target.value)} autoComplete="off"
              placeholder={copy.placeholder} maxLength={maxSearchLength} inputMode="search" enterKeyHint="search"
              aria-describedby={counterId + ' ' + notice} />
            {query && <button type="button" className="search-action" aria-label={t('clearInput')} onClick={() => fill('')}>
              <X size={17} aria-hidden="true" />
            </button>}
            <span id={counterId} className="intent-counter">{query.length} / {maxSearchLength}</span>
          </div>
          <SearchSubmit label={copy.submit} disabled={term.length < minSuggestionLength} busy={reply === 'loading'} />
        </div>
        <p id={notice} className="intent-notice">
          <ShieldCheck size={17} aria-hidden="true" />{cloudflare ? copy.providerNotice : copy.notice}
        </p>
      </form>
      <div role="status" aria-atomic="true" className="intent-status">
        {reply === 'loading' ? t('loading') : reply === 'error' ? <p className="intent-message">{copy.error}</p> : result &&
          <>{result.fallback && <p className="intent-message">{copy.fallback}</p>}
            {result.products.length ? <h3>{copy.results} <span>({result.products.length})</span></h3>
              : <p className="intent-message intent-empty"><SearchX size={19} aria-hidden="true" />{copy.empty}</p>}</>}
      </div>
      {result && result.products.length > 0 && <ul className="intent-results">
        {result.products.map(item => {
          const price = item.price && formatMoney(locale, item.price, {hideZeroFraction: true});
          return <li key={item.slug}>
            <a className="intent-result" href={storePath(locale, '/p/' + encodeURIComponent(item.slug))}>
              {item.image && <StorefrontImage src={item.image} width={72} height={72} alt="" />}
              <span className="intent-name">{item.name}</span>
              <span className="intent-stock" data-available={item.inStock}>{item.inStock ? copy.available : copy.soldOut}</span>
              {price && <strong>{item.range && copy.starting + ' '}{price}</strong>}
              <ChevronRight size={17} aria-hidden="true" />
            </a>
          </li>;
        })}
      </ul>}
      <div className="intent-examples" role="group" aria-label={copy.examples}>
        <h3>{copy.examples}</h3>
        {examples.map(([text, Icon]) =>
          <button type="button" key={text} onClick={() => fill(text)}>
            <Icon size={19} aria-hidden="true" />{text}<ArrowUpLeft size={17} aria-hidden="true" />
          </button>)}
      </div>
    </DialogContent>
  </Dialog>;
}
