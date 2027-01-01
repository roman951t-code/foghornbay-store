import {getTranslations} from 'next-intl/server';
import type {ListingDirectoryProps} from '@/components/catalog/listing-directory';
import {ActiveFilters, ListingFilters} from '@/components/catalog/listing-filters';
import {Link} from '@/i18n/navigation';
import {CabinetPagination} from '@/components/account/cabinet-pagination';
import {ProductCard} from '@/components/catalog/product-card';
import type {StoreLocale} from '@/i18n/routing';
import {cardData, type CatalogListing, type CatalogParams} from '@/lib/catalog-query';

export async function ListingResults({locale, listing, params, path, categories, collections}: ListingDirectoryProps & {
  locale: StoreLocale; listing: CatalogListing; params: CatalogParams; path: string;
}) {
  const t = await getTranslations('Listing');
  const props = {locale, listing, params, path};
  const emptyCatalog = path === '/catalog' && !Object.keys(params).length;
  return <ListingFilters {...props} categories={categories} collections={collections}>
    <ActiveFilters {...props} />
    {listing.total === 0 ? <div className="my-4 rounded-lg border bg-surface p-4">
      <p className="font-semibold">{listing.valid ? t('empty') : t('invalid')}</p>
      <p className="mt-2 text-sm text-muted-foreground">{t('emptyHelp')}</p>
      <Link className="inline-flex min-h-control items-center underline" href={emptyCatalog ? '/' : '/catalog'}>
        {emptyCatalog ? t('home') : t('browseAll')}
      </Link>
    </div> :
      <ul className="product-grid">{listing.products.map(product => <li key={product.id}>
        <ProductCard product={cardData(product)} locale={locale} /></li>)}</ul>}
    {listing.total > 0 && <CabinetPagination label={t('pagination')} page={listing.page}
      pages={listing.pages} size={listing.perPage} />}
  </ListingFilters>;
}
