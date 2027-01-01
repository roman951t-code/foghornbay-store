import {ChevronLeft, ChevronRight} from 'lucide-react';
import {useTranslations} from 'next-intl';
import type {ReactNode} from 'react';
import {Link} from '@/i18n/navigation';
import './cabinet-pagination.css';

type Props = {
  namespace: 'Listing' | 'Reviews';
  label: string;
  page: number;
  pages: number;
  href: (page: number) => string;
  children?: ReactNode;
};

const maxNumbers = 5;

export function PageNavigation({namespace, label, page, pages, href, children}: Props) {
  const t = useTranslations(namespace);
  const count = Math.min(pages, maxNumbers);
  const first = Math.max(1, Math.min(page - Math.floor(maxNumbers / 2), pages - count + 1));

  return <div className="pagination-container">
    <nav className="cabinet-pages" aria-label={label}>
      {page > 1 ? <Link rel="prev" href={href(page - 1)} aria-label={t('previous')}><ChevronLeft /></Link>
        : <button type="button" disabled aria-label={t('previous')}><ChevronLeft /></button>}
      <div className="page-numbers">
        {Array.from({length: count}, (_, index) => {
          const number = first + index;
          const name = t('page', {page: number, pages});
          return number === page
            ? <span key={number} aria-current="page">
                <span aria-hidden="true">{number}</span>
                <span className="sr-only">{name}</span>
              </span>
            : <Link key={number} href={href(number)} prefetch={false} aria-label={name}>{number}</Link>;
        })}
      </div>
      {page < pages ? <Link rel="next" href={href(page + 1)} aria-label={t('next')}><ChevronRight /></Link>
        : <button type="button" disabled aria-label={t('next')}><ChevronRight /></button>}
      {children}
    </nav>
  </div>;
}
