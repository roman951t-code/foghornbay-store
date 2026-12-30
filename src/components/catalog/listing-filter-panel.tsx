'use client';

import {IoFilter} from '@/components/ui/store-icons';
import {ChevronDown} from 'lucide-react';
import {useTranslations} from 'next-intl';
import {useId, useLayoutEffect, useOptimistic, useRef, useState, useTransition, type ReactNode} from 'react';
import {useRouter} from 'next/navigation';
import {Button} from '@/components/ui/button';
import {Spinner} from '@/components/ui/loading';
import {CatalogDialog} from '@/components/catalog-dialog';
import {Dialog, DialogContent, DialogTrigger} from '@/components/ui/dialog';
import type {Money} from '@/lib/pricing/money';
import {PriceRange} from './price-range';

type Group = {code: string; name: string; options: [string, string][]};
type Props = {
  action: string; search: string; total: number; navigation?: ReactNode; children: ReactNode;
  currency: Money['currency']; ceiling: string | null; groups: Group[];
};

function AttributeSection({name, selected, children}: {name: string; selected: boolean; children: ReactNode}) {
  const [initialOpen] = useState(selected);
  return <details className="filter-group filter-attribute" open={initialOpen}>
    <summary>{name}<ChevronDown size={16} aria-hidden="true" /></summary>
    <fieldset><legend className="sr-only">{name}</legend>{children}</fieldset>
  </details>;
}

export function ListingFilterPanel({action, search, total, navigation, currency, ceiling, groups, children}: Props) {
  const router = useRouter();
  // Streaming can briefly keep the previous and next trees in the same document.
  const titleId = useId();
  const t = useTranslations('Listing');
  const catalog = useTranslations('CatalogDialog');
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [selection, setSelection] = useOptimistic(search);
  const latest = useRef(selection);
  useLayoutEffect(() => { latest.current = selection; }, [selection]);
  const current = new URLSearchParams(selection);

  function change(update: (params: URLSearchParams) => void) {
    const params = new URLSearchParams(latest.current);
    update(params);
    if (params.toString() === latest.current) return;
    params.delete('page');
    const next = params.toString();
    latest.current = next;
    startTransition(() => {
      setSelection(next);
      router.push(next ? action + '?' + next : action, {scroll: false});
    });
  }

  const sort = current.get('sort');
  const stock = current.get('inStock');
  const available = stock === '1' || stock === 'true';
  const controls = <>
    {navigation}
    <fieldset className="filter-group"><legend className="sr-only">{t('sort')}</legend>
      <p aria-hidden="true" className="filter-heading">{t('sort')}</p>
      {(['newest', 'price-desc', 'price-asc'] as const).map(value => <label className="filter-option" key={value}>
        <input type="radio" name="sort" value={value} checked={value === sort || (value === 'newest' && sort !== 'price-desc' && sort !== 'price-asc')}
          onChange={() => change(params => value === 'newest' ? params.delete('sort') : params.set('sort', value))} />{t(value)}
      </label>)}
    </fieldset>
    <fieldset className="filter-group"><legend className="sr-only">{t('availability')}</legend>
      <p aria-hidden="true" className="filter-heading">{t('availability')}</p>
      {([['', 'all', !available && stock !== 'out'], ['1', 'inStock', available], ['out', 'outOfStock', stock === 'out']] as const)
        .map(([value, label, checked]) => <label className="filter-option" key={label}>
          <input type="radio" name="inStock" value={value} checked={checked}
            onChange={() => change(params => value ? params.set('inStock', value) : params.delete('inStock'))} />{t(label)}
        </label>)}
    </fieldset>
    <PriceRange min={current.get('min') ?? ''} max={current.get('max') ?? ''} currency={currency} ceiling={ceiling}
      onCommit={(min, max) => change(params => {
        if (min) params.set('min', min); else params.delete('min');
        if (max) params.set('max', max); else params.delete('max');
      })} />
    {groups.map(({code, name, options}) => {
      const key = 'attr.' + code;
      const values = current.getAll(key);
      return <AttributeSection key={code} name={name} selected={values.length > 0}>
          <label className="filter-option"><input type="checkbox" checked={!values.length}
            onChange={() => change(params => params.delete(key))} />{t('all')}</label>
          {options.map(([value, label]) => <label className="filter-option" key={value}>
            <input type="checkbox" name={key} value={value} checked={values.includes(value)}
              onChange={event => change(params => event.target.checked ? params.append(key, value) : params.delete(key, value))} />{label}
          </label>)}
      </AttributeSection>;
    })}
  </>;
  const results = t('results', {count: total});
  const content = <form onSubmit={e => e.preventDefault()}>
    <CatalogDialog label={catalog('title')} className="filter-catalog" />
    <div className="filter-stack">{controls}</div>
  </form>;
  return <div className="grid items-start gap-3 min-[960px]:grid-cols-[minmax(15rem,19rem)_minmax(0,1fr)]">
    <aside className="listing-sidebar grid min-w-0 gap-2">
      <section aria-label={t('filters')} className="listing-filters hidden min-[960px]:block">
        {content}
      </section>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild><Button variant="outline" className="justify-self-end min-[960px]:hidden">
          <IoFilter size={18} aria-hidden="true" />{t('filters')}
        </Button></DialogTrigger>
        <DialogContent title={t('filters')} closeLabel={t('closeFilters')} placement="end" className="filter-drawer" bodyClassName="filter-drawer-body">
          {/* The modal hides the results heading from assistive technology. */}
          <span className="sr-only" aria-live={open ? 'polite' : undefined} aria-busy={pending} aria-atomic="true">{results}</span>
          {content}
        </DialogContent>
      </Dialog>
    </aside>
    <section className="listing-results min-w-0" aria-labelledby={titleId}>
      <h2 id={titleId} aria-live={open ? undefined : 'polite'} aria-busy={pending} aria-atomic="true"
        className="flex items-center gap-2 border-b pb-2 text-lead font-semibold">
        {results}{pending && <Spinner />}
      </h2>
      {children}
    </section>
  </div>;
}
