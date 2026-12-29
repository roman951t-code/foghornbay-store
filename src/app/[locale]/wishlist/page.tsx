import {hasLocale} from 'next-intl';
import {getTranslations, setRequestLocale} from 'next-intl/server';
import {notFound} from 'next/navigation';
import {cabinetPageSize} from '@/lib/cabinet-pages';
import {WishlistContent} from '@/components/catalog/wishlist-content';
import {CabinetPagination} from '@/components/account/cabinet-pagination';
import {ProductCard} from '@/components/catalog/product-card';
import {parseWishlistSelection} from '@/lib/wishlist-pages';
import {getSharedWishlist} from '@/server/wishlist/items';
import {getCatalogDatabase} from '@/server/catalog/publication';
import {StoreShell} from '@/components/store-shell';
import {routing} from '@/i18n/routing';
import {cardData, parseCatalogQuery, type CatalogParams} from '@/lib/catalog-query';

type Props = {params: Promise<{locale: string}>; searchParams: Promise<CatalogParams>};

export async function generateMetadata({params}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({locale, namespace: 'Wishlist'});
  return {title: t('title') + ' | FOGHORNBAY', robots: {index: false, follow: false}};
}

export default async function WishlistPage({params, searchParams}: Props) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const query = await searchParams;
  const size = cabinetPageSize(query.perPage, 16);
  const parsed = parseCatalogQuery({page: query.page, sort: query.sort, perPage: String(size)});
  const {page, sort} = parsed;
  if (query.shared !== undefined) {
    const slugs = parseWishlistSelection(query.shared);
    const listing = slugs.length ? await getSharedWishlist(await getCatalogDatabase(), locale, slugs, parsed) : null;
    const t = await getTranslations('Wishlist');
    const list = await getTranslations('Listing');
    const alternate = '/wishlist?shared=' + slugs.join('.') + '&page=' + page + '&perPage=' + size + '&sort=' + sort;
    return <StoreShell scope="wishlist" className="cabinet-shell" alternateHref={alternate}>
      <article className="cabinet-collection">
        <h1 className="text-page-title font-semibold">{t('sharedTitle')}</h1>
        {listing?.total ? <>
          <p className="mt-2">{t('sharedHelp')}</p>
          <ul className="cabinet-products">{listing.products.map(product => <li key={product.id}>
            <ProductCard product={cardData(product)} locale={locale} />
          </li>)}</ul>
          <CabinetPagination label={list('pagination')} page={listing.page} pages={listing.pages} size={size} />
        </> : <p className="mt-2">{t('sharedEmpty')}</p>}
      </article>
    </StoreShell>;
  }
  const alternate = '/wishlist?page=' + page + '&perPage=' + size + '&sort=' + sort;
  return <StoreShell scope="wishlist" className="cabinet-shell" alternateHref={alternate}>
    <WishlistContent locale={locale} page={page} size={size} sort={sort} />
  </StoreShell>;
}
