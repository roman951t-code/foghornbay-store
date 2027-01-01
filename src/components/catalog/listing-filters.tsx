import type {ReactNode} from 'react';
import {RotateCcw, X} from 'lucide-react';
import {getTranslations} from 'next-intl/server';
import {getPathname, Link} from '@/i18n/navigation';
import type {StoreLocale} from '@/i18n/routing';
import {formatMoney} from '@/i18n/format';
import {parseCatalogQuery, type CatalogListing, type CatalogParams} from '@/lib/catalog-query';
import {ListingDirectory, type ListingDirectoryProps} from './listing-directory';
import {ListingFilterPanel} from './listing-filter-panel';

type Props = {locale: StoreLocale; listing: CatalogListing; params: CatalogParams; path: string};

function listingContext(params: CatalogParams) {
  const query = parseCatalogQuery(params);
  const context: Record<string, string> = {};
  if (query.search) context.q = query.search;
  if (query.promotional) context.promotional = '1';
  if (query.newArrivals) context.new = '1';
  if (query.collection && parseCatalogQuery({collection: query.collection}).valid) context.collection = query.collection;
  if (query.perPage !== 16) context.perPage = String(query.perPage);
  if (query.sort !== 'newest') context.sort = query.sort;
  return context;
}

export function ListingFilters({locale, listing, params, path, categories, collections, children}: Props & ListingDirectoryProps & {children: ReactNode}) {
  const query = parseCatalogQuery(params);
  const groups = new Map<string, {name: string; options: Map<string, string>}>();
  for (const {attribute, name, value, label} of listing.attributeOptions) {
    if (!groups.has(attribute)) groups.set(attribute, {name, options: new Map()});
    groups.get(attribute)!.options.set(value, label);
  }
  for (const {code, values} of query.attributes) {
    if (!groups.has(code)) groups.set(code, {name: code, options: new Map()});
    const group = groups.get(code)!;
    for (const value of values) if (!group.options.has(value)) group.options.set(value, value);
  }
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (Array.isArray(value)) value.forEach(item => search.append(name, item));
    else if (value !== undefined) search.set(name, value);
  }
  const directory = <ListingDirectory categories={categories} collections={collections} query={query} />;
  // Changing collections closes the drawer. Refining the current selection keeps it open.
  const scope = query.collection ?? (query.promotional ? 'promotional=1' : '');
  return <ListingFilterPanel key={path + '?' + scope} action={getPathname({locale, href: path})} search={search.toString()}
    currency={listing.currency} ceiling={listing.priceCeilingMinor} total={listing.total} navigation={directory}
    groups={Array.from(groups, ([code, {name, options}]) => ({code, name, options: [...options]}))}>
    {children}
  </ListingFilterPanel>;
}

export async function ActiveFilters({locale, listing, params, path}: Props) {
  const t = await getTranslations('Listing');
  const query = parseCatalogQuery(params);
  const chips: {key: string; label: string; value?: string}[] = [];
  if (query.outOfStock) chips.push({key: 'inStock', label: t('outOfStock')});
  if (query.inStock) chips.push({key: 'inStock', label: t('inStock')});
  for (const key of ['min', 'max'] as const) {
    const bound = query[key];
    if (bound !== null) chips.push({key, label: t(key === 'min' ? 'from' : 'upTo', {
      price: formatMoney(locale, {currency: listing.currency, minor: String(bound)})
    })});
  }
  for (const {code, values} of query.attributes) {
    for (const value of values) {
      const option = listing.attributeOptions.find(item => item.attribute === code && item.value === value);
      chips.push({key: 'attr.' + code, value, label: option ? option.name + ' · ' + option.label : code + ' · ' + value});
    }
  }
  if (!chips.length && listing.valid) return null;
  return <nav aria-label={t('active')} className="active-filters">
    {chips.map(({key, value, label}) => {
      const remaining = {...params};
      delete remaining.page;
      delete remaining[key];
      const previous = params[key];
      if (value && Array.isArray(previous)) {
        const others = previous.filter(item => item !== value);
        if (others.length) remaining[key] = others;
      }
      return <Link key={key + '/' + (value ?? '')} scroll={false} href={{pathname: path, query: remaining}}
        aria-label={t('remove', {filter: label})} className="active-filter">
        <span>{label}</span><X size={22} strokeWidth={2.25} aria-hidden="true" />
      </Link>;
    })}
    <Link scroll={false} className="filter-reset" href={{pathname: path, query: listingContext(params)}} aria-label={t('clear')}>
      <RotateCcw size={16} aria-hidden="true" />
      <span>{t('clear')}</span><span>{t('clearShort')}</span>
    </Link>
  </nav>;
}
