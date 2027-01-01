'use client';

import {useLocale, useTranslations} from 'next-intl';
import {useEffect, useLayoutEffect, useRef, useState, type PointerEvent} from 'react';
import {formatMoney} from '@/i18n/format';
import type {StoreLocale} from '@/i18n/routing';
import {minorBound} from '@/lib/catalog-query';
import type {Money} from '@/lib/pricing/money';

type Bound = 'min' | 'max';
type Prices = Record<Bound, string>;
type Props = Prices & {currency: Money['currency']; ceiling: string | null; onCommit: (min: string, max: string) => void};
const bounds = ['min', 'max'] as const;
const higher = (a: bigint, b: bigint) => a > b ? a : b;
const lower = (a: bigint, b: bigint) => a < b ? a : b;
const amount = (minor: bigint) => (minor / 100n).toString() + (minor % 100n ? '.' + (minor % 100n).toString().padStart(2, '0') : '');
const normalize = (price: string) => price.trim().replace(',', '.');

export function PriceRange({min, max, currency, ceiling, onCommit}: Props) {
  const t = useTranslations('Listing');
  const locale = useLocale() as StoreLocale;
  const [draft, setDraft] = useState<Prices>({min, max});
  const [previous, setPrevious] = useState({min, max});
  if (previous.min !== min || previous.max !== max) {
    setPrevious({min, max});
    setDraft({min, max});
  }
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const commit = useRef(onCommit);
  useLayoutEffect(() => { commit.current = onCommit; }, [onCommit]);
  useEffect(() => {
    const cancel = () => clearTimeout(timer.current);
    const restore = () => {
      cancel();
      const query = new URLSearchParams(window.location.search);
      setDraft({min: query.get('min') ?? '', max: query.get('max') ?? ''});
    };
    window.addEventListener('popstate', restore);
    return () => { cancel(); window.removeEventListener('popstate', restore); };
  }, [min, max]);
  const active = useRef<Bound | 'both' | null>(null);
  const rail = useRef<HTMLDivElement>(null);
  const sliders = useRef<Partial<Record<Bound, HTMLInputElement | null>>>({});
  const top = higher(BigInt(ceiling ?? '0'), higher(minorBound(min) ?? 0n, minorBound(max) ?? 0n));
  // Keep exact cents for normal prices and a safe native range for very large amounts.
  const steps = lower(top, 1_000_000_000n) || 1n;
  const position = (value: bigint) => Number((value * steps + top / 2n) / (top || 1n));
  const at = (step: number) => (BigInt(step) * top + steps / 2n) / steps;
  const percent = (value: bigint) => 100 * position(value) / Number(steps);
  const valid = (prices: Prices) => {
    const low = minorBound(normalize(prices.min)), high = minorBound(normalize(prices.max));
    return low !== undefined && high !== undefined && (low === null || high === null || low <= high);
  };
  const prices = valid(draft) ? draft : {min, max};
  const values = {min: lower(top, minorBound(normalize(prices.min)) ?? 0n), max: lower(top, minorBound(normalize(prices.max)) ?? top)};
  function apply(prices: Prices) {
    clearTimeout(timer.current);
    if (valid(prices)) commit.current(normalize(prices.min), normalize(prices.max));
  }
  function slide(bound: Bound, value: bigint) {
    const limited = bound === 'min' ? lower(value, values.max) : higher(value, values.min);
    const next = {...prices, [bound]: limited === (bound === 'min' ? 0n : top) ? '' : amount(limited)};
    setDraft(next);
    return next;
  }
  function pointerPrice(event: PointerEvent<HTMLDivElement>) {
    const rect = rail.current!.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / (rect.width || 1)));
    return at(Math.round(fraction * Number(steps)));
  }
  function movePointer(event: PointerEvent<HTMLDivElement>, finish: boolean) {
    if (!active.current || !event.isPrimary) return;
    const value = pointerPrice(event);
    let bound = active.current;
    if (bound === 'both') {
      if (value === values.min) {
        if (finish) active.current = null;
        return;
      }
      bound = value < values.min ? 'min' : 'max';
      sliders.current[bound]?.focus({preventScroll: true});
    }
    active.current = finish ? null : bound;
    const next = slide(bound, value);
    if (finish) apply(next);
  }
  const disabled = ceiling === null || top === 0n;
  return <fieldset className="filter-group filter-price">
    <legend className="sr-only">{t('priceRange', {currency})}</legend>
    <p aria-hidden="true" className="filter-heading">{t('priceRange', {currency})}</p>
    <div className="filter-prices">{bounds.map(bound => <label key={bound}>
      <span className="sr-only">{t(bound)}</span>
      <input name={bound} type="text" inputMode="decimal" autoComplete="off" placeholder={amount(bound === 'min' ? 0n : top)}
        aria-invalid={!valid(draft)} value={draft[bound]} onChange={event => {
          const next = {...draft, [bound]: event.target.value};
          setDraft(next);
          clearTimeout(timer.current);
          if (valid(next)) timer.current = setTimeout(() => apply(next), 500);
        }} onBlur={() => apply(draft)} onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); apply(draft); }
        }} />
    </label>)}</div>
    {!valid(draft) && <p role="alert" className="text-sm">{t('invalidPrice')}</p>}
    <div className="price-slider" data-disabled={disabled}
      onPointerDown={event => {
        if (disabled || !event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        clearTimeout(timer.current);
        const value = pointerPrice(event);
        event.currentTarget.setPointerCapture(event.pointerId);
        const thumb = sliders.current.min?.getBoundingClientRect();
        if (values.min === values.max && thumb && event.clientX >= thumb.left && event.clientX <= thumb.right) {
          active.current = 'both';
          return;
        }
        const bound = value < values.min || (value < values.max && value - values.min <= values.max - value) ? 'min' : 'max';
        active.current = bound;
        sliders.current[bound]?.focus({preventScroll: true});
        slide(bound, value);
      }}
      onPointerMove={event => movePointer(event, false)}
      onPointerUp={event => movePointer(event, true)}
      onPointerCancel={() => { active.current = null; setDraft({min, max}); }}>
      <div ref={rail} className="price-rail">
        <div className="price-interval" style={{left: percent(values.min) + '%', right: (100 - percent(values.max)) + '%'}} />
        {bounds.map(bound => <label key={bound} className="price-handle" style={{left: percent(values[bound]) + '%'}}>
          <input ref={node => { sliders.current[bound] = node; }} type="range" step={1}
            min={bound === 'max' ? position(values.min) : 0} max={bound === 'min' ? position(values.max) : Number(steps)}
            disabled={disabled} aria-label={t(bound)} aria-valuetext={formatMoney(locale, {currency, minor: String(values[bound])})}
            value={position(values[bound])} onChange={event => apply(slide(bound, at(Number(event.target.value))))} />
          <span aria-hidden="true" />
        </label>)}
      </div>
    </div>
  </fieldset>;
}
