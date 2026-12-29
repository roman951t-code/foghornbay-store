'use client';

import {useEffect, useRef, useState} from 'react';
import {useLocale, useTranslations} from 'next-intl';
import {ArrowUpRight, ChevronRight, ImageOff, Plus, RotateCcw, Search, Sparkles, X} from 'lucide-react';
import {formatMoney} from '@/i18n/format';
import {storePath, type StoreLocale} from '@/i18n/routing';
import {compareProducts, type ComparisonItem as Item} from '@/lib/comparison';
import {onCatalogReturn} from '@/lib/catalog-return';
import {StorefrontImage} from './ui/store-image';
import {Button} from './ui/button';
import {LoadingState, SkeletonRows} from './ui/loading';

function Photo({item, size = 56}: {item: Item; size?: number}) {
  return item.image ? <StorefrontImage alt="" width={size} height={size} src={item.image} /> : <ImageOff aria-hidden="true" />;
}

function Price({item}: {item: Item}) {
  const t = useTranslations('ProductCard');
  const locale = useLocale() as StoreLocale;
  const price = item.price && formatMoney(locale, item.price, {hideZeroFraction: true});
  return <strong>{price ? item.range ? t('from', {price}) : price : t('unpriced')}</strong>;
}

function suggestions(products: Item[]) {
  const pairs: [Item, Item][] = [];
  for (const item of products) {
    if (!item.inStock || !item.matches?.length || pairs.some(([a]) => a.category === item.category)) continue;
    const other = products.find(model => model.slug === item.matches?.[0]);
    if (other?.inStock && item.category && item.category === other.category && other.matches?.[0] === item.slug) {
      pairs.push([item, other]);
      if (pairs.length === 2) break;
    }
  }
  return pairs;
}

type Selection = {selection: string[]; select: (slugs: string[]) => void};

function Picker({products, first, select}: {products: Item[]; first?: Item; select: Selection['select']}) {
  const t = useTranslations('Compare');
  const card = useTranslations('ProductCard');
  const clear = useTranslations('Search');
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(8);
  const term = query.trim().toLowerCase();
  const pairs = !first && !term ? suggestions(products) : [];
  const matches = term ? [] : first?.matches?.flatMap(slug => products.filter(item => item.slug === slug)) ?? [];
  const results = products.filter(item => item !== first && !matches.includes(item) &&
    (item.name + ' ' + item.category).toLowerCase().includes(term));

  function option(item: Item) {
    return <li key={item.slug}>
      <button className="compare-option" type="button" onClick={() => select(first ? [first.slug, item.slug] : [item.slug])}>
        <Photo item={item} />
        <span>{item.name}<small data-stock={item.inStock}>{item.inStock ? t('available') : card('soldOut')}</small></span>
        <Price item={item} /><Plus size={18} aria-hidden="true" />
      </button>
    </li>;
  }

  return <>
    {first && <div className="compare-selected">
      <Photo item={first} /><span>{first.name}</span>
      <Button variant="icon" aria-label={t('remove', {name: first.name})} onClick={() => select([])}><X size={18} /></Button>
    </div>}
    <h3 aria-live="polite">{t(first ? 'next' : 'first')}</h3>
    <div className="compare-search">
      <Search size={19} aria-hidden="true" />
      <input ref={input} type="text" maxLength={100} autoComplete="off" placeholder={t('search')} aria-label={t('search')}
        value={query} onChange={event => {setQuery(event.target.value); setLimit(8);}} />
      {query && <Button variant="icon" aria-label={clear('clearInput')} onClick={() => {setQuery(''); input.current?.focus();}}>
        <X size={17} />
      </Button>}
    </div>
    {pairs.length > 0 && <>
      <h4><Sparkles size={17} aria-hidden="true" />{t('pairs')}</h4>
      <div className="compare-pairs">
        {pairs.map(([a, b]) => <button key={a.slug} type="button" onClick={() => select([a.slug, b.slug])}
          aria-label={[a.category, a.name, t('vs'), b.name].join(' ')}>
          <span><Photo item={a} /><Photo item={b} /></span><span>{a.category}</span><ChevronRight size={18} aria-hidden="true" />
        </button>)}
      </div>
    </>}
    {matches.length > 0 && <>
      <h4><Sparkles size={17} aria-hidden="true" />{t('matches')}</h4>
      <ul>{matches.map(option)}</ul>
    </>}
    {results.length ? <>
      <h4>{t(term ? 'found' : matches.length ? 'others' : 'products')} · {results.length}</h4>
      <ul>{results.slice(0, limit).map(option)}</ul>
      {results.length > limit && <Button variant="outline" className="compare-more" onClick={() => setLimit(limit + 12)}>{t('more')}</Button>}
    </> : term && <p className="my-5" role="status">{t('empty')}</p>}
  </>;
}

function Result({items, select, products}: {items: [Item, Item]; select: Selection['select']; products: Item[]}) {
  const t = useTranslations('Compare');
  const card = useTranslations('ProductCard');
  const locale = useLocale() as StoreLocale;
  const [onlyDiff, setOnlyDiff] = useState(false);
  const [left, right] = items;
  const {match, rows, difference} = compareProducts(left, right);
  const alternative = match === 'distant' && products.find(item => item.slug === left.matches?.[0] && item.inStock);
  const key = rows.find(row => !row.same && row.values.every(Boolean));
  const rating = (item: Item) => item.rating === null ? t('noReviews') : card('rating', {
    value: new Intl.NumberFormat(locale, {maximumFractionDigits: 1}).format(item.rating), count: item.reviewCount
  });
  const details = [
    {code: '_category', name: t('category'), values: items.map(item => item.category)},
    {code: '_rating', name: t('rating'), values: items.map(rating)},
    ...rows
  ].filter(row => !onlyDiff || row.values[0] !== row.values[1]);

  return <>
    <div className="compare-duo">
      {items.map((item, index) => <div className="compare-product" key={item.slug}>
        <Button variant="icon" aria-label={t('remove', {name: item.name})} onClick={() => select([items[1 - index].slug])}>
          <X size={18} />
        </Button>
        <a href={storePath(locale, '/p/' + encodeURIComponent(item.slug))}>
          <Photo item={item} size={128} /><span>{item.name} <ArrowUpRight size={15} aria-hidden="true" /></span>
        </a>
        <Price item={item} />
        <small data-stock={item.inStock}>{item.inStock ? t('available') : card('soldOut')}</small>
      </div>)}
    </div>
    <section className="compare-summary" aria-live="polite">
      <h3><Sparkles size={19} aria-hidden="true" />{t('overview')}</h3>
      <p>{t(match)} {difference && (difference.cheaper
        ? t(left.range || right.range ? 'startsLower' : 'cheaper', {name: difference.cheaper.name,
          amount: formatMoney(locale, difference.amount, {hideZeroFraction: true})})
        : t('equal'))}</p>
      {key && <p>{t('keyDifference', {attribute: key.name, left: key.values[0]!, right: key.values[1]!})}</p>}
      {alternative && <button className="compare-alternative" type="button" onClick={() => select([left.slug, alternative.slug])}>
        <Photo item={alternative} size={44} /><span>{t('alternative')}<strong>{alternative.name}</strong></span>
        <ChevronRight size={18} aria-hidden="true" />
      </button>}
    </section>
    <div className="compare-switch">
      <h3>{t('specs')}</h3>
      <label><input type="checkbox" role="switch" checked={onlyDiff} onChange={event => setOnlyDiff(event.target.checked)} />{t('diff')}</label>
    </div>
    {details.length ? <table className="compare-table" aria-label={t('specs')}>
      <thead><tr>
        <th scope="col"><span>{t('attribute')}</span></th>
        {items.map(item => <th key={item.slug} scope="col">
          <div className="compare-column"><Photo item={item} size={36} />{item.name}</div>
        </th>)}
      </tr></thead>
      <tbody>{details.map(row => <tr key={row.code}>
        <th scope="row">{row.name}</th>
        {row.values.map((value, index) => <td key={items[index].slug}>{value || <em>{t('missing')}</em>}</td>)}
      </tr>)}</tbody>
    </table> : <p role="status">{t('same')}</p>}
    <details><summary>{t('descriptions')}</summary>
      {items.map(item => <p key={item.slug}><strong>{item.name}</strong> · {item.description}</p>)}
    </details>
    <Button className="compare-more" variant="outline" onClick={() => select([])}><RotateCcw size={16} />{t('reset')}</Button>
  </>;
}

export default function Comparison({selection, select}: Selection) {
  const locale = useLocale();
  const t = useTranslations('Compare');
  const store = useTranslations('Store');
  const [catalog, setCatalog] = useState<Item[] | 'error' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => { controller.abort(); setCatalog('error'); }, 10000);
    // A discarded Strict Mode mount should not start another catalog request.
    async function load() {
      await Promise.resolve();
      if (controller.signal.aborted) return;
      const response = await fetch('/api/catalog/compare?locale=' + locale, {
        signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store'
      });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!controller.signal.aborted) setCatalog(Array.isArray(data) ? data : 'error');
    }
    load().catch(() => {
      if (!controller.signal.aborted) setCatalog('error');
    }).finally(() => window.clearTimeout(timer));
    const stop = onCatalogReturn(() => setAttempt(n => n + 1));
    return () => { stop(); window.clearTimeout(timer); controller.abort(); };
  }, [locale, attempt]);

  useEffect(() => {
    if (!Array.isArray(catalog)) return;
    const current = selection.filter(slug => catalog.some(item => item.slug === slug));
    if (current.length !== selection.length) select(current);
  }, [catalog, selection, select]);

  function choose(slugs: string[]) {
    select(slugs);
    panel.current?.parentElement?.scrollTo(0, 0);
    panel.current?.focus({preventScroll: true});
  }

  if (!catalog) return <LoadingState label={store('loading')}><SkeletonRows count={4} compact /></LoadingState>;
  if (catalog === 'error') return <div role="alert"><p>{t('failed')}</p>
    <Button className="mt-4" icon="retry" onClick={() => {setCatalog(null); setAttempt(n => n + 1);}}>{t('retry')}</Button></div>;
  if (catalog.length < 2) return <p role="status">{t('short')}</p>;
  const [left, right] = selection.flatMap(slug => catalog.filter(item => item.slug === slug));
  return <div ref={panel} tabIndex={-1} className="compare-panel">
    {left && right ? <Result key={right.slug} items={[left, right]} products={catalog} select={choose} />
      : <Picker key={left?.slug ?? ''} products={catalog} first={left} select={choose} />}
  </div>;
}
