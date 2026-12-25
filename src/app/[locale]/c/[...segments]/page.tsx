import {publicMetadata} from '@/lib/store-seo';
import {Folder} from 'lucide-react';
import {StoreImage} from '@/components/ui/store-image';
import {cache} from 'react';
import {hasLocale} from 'next-intl';
import {getTranslations, setRequestLocale} from 'next-intl/server';
import {notFound} from 'next/navigation';
import {ListingResults} from '@/components/listing-results';
import {parseCatalogQuery, type CatalogParams} from '@/lib/catalog-query';
import {ButtonIcon, buttonVariants} from '@/components/ui/button';
import {CatalogEntry} from '@/components/catalog-entry';
import {CatalogBreadcrumbs} from '@/components/catalog/breadcrumbs';
import {Link} from '@/i18n/navigation';
import {routing, type StoreLocale} from '@/i18n/routing';
import {getPublicCategory} from '@/server/catalog/category-tree';
import {getDatabase} from '@/server/db';

export const dynamic = 'force-dynamic';
type Props = {params: Promise<{locale: string; segments: string[]}>; searchParams?: Promise<CatalogParams>};

// React compares cache arguments by identity. Use the same primitive key for metadata
// and the page even when Next supplies separate objects with repeated filter values.
const readCategory = cache(async (locale: StoreLocale, query: string, ...segments: string[]) => {
  const filters: CatalogParams = JSON.parse(query);
  const category = await getPublicCategory(getDatabase(), locale, segments, parseCatalogQuery(filters));
  if (!category) notFound();
  return category;
});

async function categoryPageData({params, searchParams}: Props) {
  const {locale, segments: routeSegments} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  // Next can supply the same Ukrainian path encoded to the page and decoded to metadata.
  let segments: string[];
  try {
    segments = routeSegments.map(segment => decodeURIComponent(segment));
  } catch {
    notFound();
  }
  const filters = await searchParams ?? {};
  const category = await readCategory(locale, JSON.stringify(filters), ...segments);
  return {locale, category, filters};
}

export async function generateMetadata(props: Props) {
  const {locale, category} = await categoryPageData(props);
  const t = await getTranslations({locale, namespace: 'Store'});
  return publicMetadata(locale, category.href, {
    title: category.name, description: category.description || t('categoryDescription', {category: category.name}),
    alternate: category.alternateHref
  });
}

export default async function CategoryPage(props: Props) {
  const {locale, category, filters} = await categoryPageData(props);
  const t = await getTranslations('Catalog');
  const dialog = await getTranslations('CatalogDialog');
  const trail = <CatalogBreadcrumbs label={t('ancestors')} ancestors={category.ancestors}>{category.name}</CatalogBreadcrumbs>;
  return <CatalogEntry name={category.name} description={category.description} alternateHref={category.alternateHref} trail={trail}>
    {category.children.length > 0 && <nav aria-label={t('children')} className="mt-8">
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-5">
        {category.children.map((item, index) => <li key={item.id} className="min-w-0">
          <Link href={item.href}
            className="group flex h-full flex-col overflow-hidden rounded-lg border bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            <span className="grid aspect-[316/186] place-items-center overflow-hidden bg-muted">
              {item.image ? <StoreImage src={item.image} alt="" width={316} height={186} preload={index === 0}
                sizes="(max-width: 540px) 95vw, (max-width: 1023px) 48vw, (max-width: 1279px) 33vw, 25vw" className="size-full object-cover" />
                : <Folder aria-hidden="true" className="size-10 text-muted-foreground" />}
            </span>
            <span className="m-4 text-base font-semibold wrap-anywhere">{item.name}</span>
            <span className={buttonVariants({variant: 'outline', className: 'mx-4 mt-auto mb-4 group-hover:bg-muted'})}>
              <ButtonIcon action="next" />{dialog('viewProducts')}
            </span>
          </Link>
        </li>)}
      </ul>
    </nav>}
    {category.listing && <div className="mt-8">
      <ListingResults locale={locale} listing={category.listing} params={filters} path={category.href} collections={category.collections} />
    </div>}
  </CatalogEntry>;
}
