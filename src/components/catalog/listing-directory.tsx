import {Backpack, BadgePercent, Check, ChevronDown, Headphones, Layers, Mic, Monitor, type LucideIcon} from 'lucide-react';
import {getTranslations} from 'next-intl/server';
import {Link} from '@/i18n/navigation';
import {campaignOnlyCollection, promotionalSelection, type CatalogQuery, type DirectoryLink} from '@/lib/catalog-query';

const collectionIcons = new Map<string, LucideIcon>([
  ['demo-desk-essentials', Monitor],
  ['demo-weekend-bag', Backpack],
  ['demo-creator-bench', Mic],
  ['demo-listening-corner', Headphones]
]);

function DepartmentLinks({items, viewAll, level = 0}: {items: DirectoryLink[]; viewAll: string; level?: number}) {
  return <ul className="filter-tree">{items.map(item => <li key={item.href}>
    {item.children.length ? <details open={level === 0}>
      <summary>{item.name}<ChevronDown size={16} aria-hidden="true" /></summary>
      <div className="filter-children">
        <Link href={item.href} className="filter-parent-link">{viewAll}</Link>
        <DepartmentLinks items={item.children} viewAll={viewAll} level={level + 1} />
      </div>
    </details> : <Link href={item.href}>{item.name}</Link>}
  </li>)}</ul>;
}

export type ListingDirectoryProps = {
  categories?: DirectoryLink[];
  collections: {slug: string; title: string}[];
};

export async function ListingDirectory({categories, collections, query}: ListingDirectoryProps & {query: CatalogQuery}) {
  const t = await getTranslations();
  const label = t('ProductCard.collections');
  const links = [
    {title: t('Directory.promotional'), params: promotionalSelection, Icon: BadgePercent, current: query.promotional && !query.collection},
    ...collections.filter(item => item.slug !== campaignOnlyCollection).map(({slug, title}) => ({
      title, params: {collection: slug}, Icon: collectionIcons.get(slug) ?? Layers, current: query.collection === slug
    }))
  ];
  return <div className="filter-directory">
    {categories && <nav aria-label={t('Directory.departments')}>
      {categories.length ? <DepartmentLinks items={categories} viewAll={t('CatalogDialog.viewGroup')} /> : <p>{t('Directory.noDepartments')}</p>}
    </nav>}
    <nav className="filter-collections" aria-label={label}>
      <h2>{label}</h2>
      <ul>{links.map(({title, params, Icon, current}) =>
        <li key={'collection' in params ? params.collection : 'promotional=1'}>
          <Link href={{pathname: '/catalog', query: params}} prefetch={false} aria-current={current ? 'page' : undefined}>
            <span className="collection-icon" aria-hidden="true"><Icon size={17} /></span>
            <span>{title}</span>
            {current && <Check size={16} strokeWidth={2.5} aria-hidden="true" />}
          </Link>
        </li>)}</ul>
    </nav>
  </div>;
}
