'use client';

import {useTranslations} from 'next-intl';
import {useSearchParams} from 'next/navigation';
import {useTransition} from 'react';
import {usePathname, useRouter} from '@/i18n/navigation';
import {cabinetPageSizes} from '@/lib/cabinet-pages';
import {CabinetSelect} from './cabinet-select';
import {PageNavigation} from './page-navigation';

export function CabinetPagination({page, pages, size, label}: {page: number; pages: number; size: number; label: string}) {
  const t = useTranslations('Listing');
  const path = usePathname();
  const search = useSearchParams();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // Shared catalog URLs may have a valid page size outside the cabinet presets.
  const sizes = cabinetPageSizes.some(n => n === size) ? cabinetPageSizes : [...cabinetPageSizes, size].sort((a, b) => a - b);
  function href(next: number, perPage = size) {
    const params = new URLSearchParams(search.toString());
    if (next === 1) params.delete('page'); else params.set('page', String(next));
    params.set('perPage', String(perPage));
    return path + '?' + params;
  }
  return <PageNavigation namespace="Listing" label={label} page={page} pages={pages} href={href}>
    <label>{t('perPage')}<CabinetSelect pageSize value={size} aria-busy={pending} onChange={event => {
      const next = href(1, Number(event.target.value));
      startTransition(() => router.push(next, {scroll: false}));
    }}>
      {sizes.map(n => <option key={n}>{n}</option>)}</CabinetSelect></label>
  </PageNavigation>;
}
