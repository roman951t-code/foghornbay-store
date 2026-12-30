import {getTranslations} from 'next-intl/server';
import type {ReactNode} from 'react';
import {CatalogDialog} from '@/components/catalog-dialog';
import {Link} from '@/i18n/navigation';
import './breadcrumbs.css';

export async function CatalogBreadcrumbs({label, ancestors, children}: {
  label: string;
  ancestors: {name: string; href: string}[];
  children: ReactNode;
}) {
  const store = await getTranslations('Store');
  return <nav className="catalog-path" aria-label={label}>
    <ol>
      <li><CatalogDialog label={store('catalog')} className="path-catalog" /></li>
      {ancestors.map(item => <li key={item.href}>
        <Link href={item.href}>{item.name}</Link>
      </li>)}
      <li aria-current="page"><div>{children}</div></li>
    </ol>
  </nav>;
}
