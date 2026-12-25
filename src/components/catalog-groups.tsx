'use client';

import {BsChevronRight} from '@/components/ui/store-icons';
import {Folder} from 'lucide-react';
import {StorefrontImage} from '@/components/ui/store-image';
import {useTranslations} from 'next-intl';
import {Link} from '@/i18n/navigation';
import type {CatalogBranch} from '@/lib/catalog-query';
import './catalog-groups.css';

export function CategoryPhoto({node, width, height}: {node: CatalogBranch; width: number; height: number}) {
  return node.image ? <StorefrontImage src={node.image} width={width} height={height} alt="" className="catalog-photo" /> :
    <span className="catalog-photo catalog-placeholder" aria-hidden="true"><Folder size={28} /></span>;
}

function Descendants({nodes}: {nodes: CatalogBranch[]}) {
  const t = useTranslations('Catalog');
  return <ul className="catalog-descendants">
    {nodes.map(node => <li key={node.href}>
      <Link href={node.href} prefetch={false} aria-label={node.name + ', ' + t('products', {count: node.productCount})}>
        {node.name} <span className="catalog-total">({node.productCount})</span>
      </Link>
      {node.children.length > 0 && <Descendants nodes={node.children} />}
    </li>)}
  </ul>;
}

export function CategoryAction({node}: {node: CatalogBranch}) {
  const t = useTranslations('CatalogDialog');
  return <Link href={node.href} className="store-button catalog-category-action" aria-label={t('viewCategory') + ' ' + node.name}>
    {t('viewCategory')}<BsChevronRight aria-hidden="true" size={18} />
  </Link>;
}

export function CatalogGroups({department}: {department: CatalogBranch}) {
  const t = useTranslations('Catalog');
  const dialog = useTranslations('CatalogDialog');
  const groups = department.children.length ? department.children : [department];
  return <ul className="catalog-groups">
    {groups.map(group => <li key={group.href} className="catalog-group">
      <Link href={group.href} className="catalog-group-title" prefetch={false}>
        <CategoryPhoto node={group} width={140} height={90} />
        <span>{group.name}<BsChevronRight aria-hidden="true" size={15} /></span>
      </Link>
      {group.children.length > 0 && <Descendants nodes={group.children} />}
      {group.products.length > 0 && <ul className="catalog-examples">
        {group.products.map(product => <li key={product.href}>
          <Link href={product.href} prefetch={false}>{product.name}</Link>
        </li>)}
      </ul>}
      <div className="catalog-group-actions">
        <Link href={group.href} className="catalog-view-all" prefetch={false}
          aria-label={dialog('viewGroup') + ' ' + group.name}>{dialog('viewGroup')}</Link>
        <span className="catalog-total">{t('products', {count: group.productCount})}</span>
      </div>
    </li>)}
  </ul>;
}
