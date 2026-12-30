'use client';

import {useSearchParams} from 'next/navigation';
import {useTranslations} from 'next-intl';
import {usePathname} from '@/i18n/navigation';
import {PageNavigation} from './page-navigation';

export function ReviewPagination({page, pages, product = false}: {page: number; pages: number; product?: boolean}) {
  const t = useTranslations('Reviews');
  const search = useSearchParams();
  const path = usePathname();
  function href(next: number) {
    const params = new URLSearchParams(search.toString());
    const key = product ? 'reviewPage' : 'page';
    if (next === 1) params.delete(key);
    else params.set(key, String(next));
    return path + (params.size ? '?' + params.toString() : '') + (product ? '#reviews' : '');
  }
  if (pages < 2) return null;
  return <PageNavigation namespace="Reviews" label={t('pages')} page={page} pages={pages} href={href} />;
}
