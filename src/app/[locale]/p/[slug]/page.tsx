import {getCatalogDatabase, readProductSeo} from '@/server/catalog/publication';
import {publicMetadata} from '@/lib/store-seo';
import {cardData} from '@/lib/catalog-query';
import {cache} from 'react';
import {CatalogBreadcrumbs} from '@/components/catalog/breadcrumbs';
import {hasLocale} from 'next-intl';
import {getTranslations, setRequestLocale} from 'next-intl/server';
import {notFound} from 'next/navigation';
import {ProductVisit} from '@/components/account/product-visit';
import {ProductGallery} from '@/components/catalog/product-gallery';
import {ProductDetailView} from '@/components/catalog/product-detail-view';
import {ProductRail} from '@/components/catalog/product-rail';
import {StoreShell} from '@/components/store-shell';
import {formatMoney, formatProductSaving, formatStoreDate} from '@/i18n/format';
import '@/components/account/reviews.css';
import '@/components/catalog/product-detail.css';
import {RatingStars} from '@/components/catalog/rating-stars';
import {ReviewContent} from '@/components/account/review-content';
import {ReviewPagination} from '@/components/account/review-pagination';
import {AccountControl} from '@/components/auth/account-control';
import {reviewPageNumber} from '@/lib/reviews';
import {readStoreAuth} from '@/server/auth/store-session';
import {getOwnProductReview, getProductReviewPage} from '@/server/reviews/reviews';
import {ProductReviewForm} from '@/components/catalog/product-review-form';
import {routing} from '@/i18n/routing';
import {getPublicProductBySlug} from '@/server/catalog/published-product';
import {getDatabase} from '@/server/db';

export const dynamic = 'force-dynamic';
type Props = {params: Promise<{locale: string; slug: string}>; searchParams?: Promise<{reviewPage?: string | string[]}>};

const readProduct = cache(async (locale: string, slug: string) => {
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const product = await getPublicProductBySlug(await getCatalogDatabase(), locale, slug);
  if (!product) notFound();
  return {...product, locale};
});

export async function generateMetadata({params}: Props) {
  const {locale, slug} = await params;
  const product = await readProduct(locale, slug);
  const seo = await readProductSeo(getDatabase(), product.id, product.locale);
  return publicMetadata(product.locale, '/p/' + product.slug, {
    title: seo?.title || product.name, description: seo?.description || product.description || product.name,
    alternate: product.alternateHref, image: product.images[0]?.url
  });
}

export default async function ProductPage({params, searchParams}: Props) {
  const {locale, slug} = await params;
  const product = await readProduct(locale, slug);
  const {session} = await readStoreAuth();
  const owner = session.status === 'authenticated' ? session.user.id : null;
  const requestedPage = reviewPageNumber((await searchParams)?.reviewPage);
  const [t, card, reviews, ownReview] = await Promise.all([getTranslations('ProductDetail'),
    getTranslations('ProductCard'), getProductReviewPage(getDatabase(), product.id, product.locale, requestedPage),
    owner ? getOwnProductReview(getDatabase(), owner, product.id) : null]);
  const variants = product.variants.map(({id, sku, stock, label, price, regular, quantityPrice}) => ({
    id, sku, stock, label, offer: {price, regular}, price: price && formatMoney(product.locale, price),
    quantityPrice: quantityPrice && formatMoney(product.locale, quantityPrice),
    regular: regular && formatMoney(product.locale, regular), saving: formatProductSaving(product.locale, regular, price)
  }));
  const rateDate = product.variantRateRecordedAt;
  const exchangeRateDate = rateDate ? {iso: rateDate, label: formatStoreDate(product.locale, new Date(rateDate))} : null;
  const reviewLabel = reviews.average === null ? card('noReviews') : card('rating', {
    value: new Intl.NumberFormat(locale, {maximumFractionDigits: 1}).format(reviews.average), count: reviews.count
  });
  return <StoreShell scope="product" alternateHref={product.alternateHref}>
    <ProductVisit key={`visit-${product.id}`} owner={owner} productId={product.id} locale={product.locale} />
    <CatalogBreadcrumbs label={t('path')} ancestors={product.breadcrumbs}><h1>{product.name}</h1></CatalogBreadcrumbs>
    <ProductDetailView key={product.id} id={product.id} slug={product.slug} name={product.name} description={product.description} variants={variants}
        categoryHref={product.similarCategoryHref}
        variantDimension={product.variantDimension} defaultId={product.defaultVariantId} rateDate={exchangeRateDate} rating={reviews.average} reviewLabel={reviewLabel}
        image={product.images[0]} gallery={<ProductGallery name={product.name} images={product.images} />}
        recommendations={product.related.length > 0 && <ProductRail id="related-title"
          title={t('related')} products={product.related.map(cardData)} locale={product.locale} />}
        specifications={product.specs.length ? <dl className="detail-specs">
        {product.specs.map(spec => <div key={spec.code + '-' + spec.label} className="detail-spec-row">
          <dt>{spec.name}</dt><dd>{spec.label}</dd></div>)}
      </dl> : <p className="detail-specs">{t('noSpecs')}</p>}
        reviews={<div className="grid gap-4"><section className="review-panel review-heading">
          <div><h2 className="font-semibold">{t('reviews')} <span className="rounded-full bg-muted px-2">{reviews.count}</span></h2>
            <p className="review-meta mt-2" aria-label={reviewLabel}>{reviews.average === null ? card('noReviews') :
              <span><strong className="text-2xl font-bold">{new Intl.NumberFormat(locale, {maximumFractionDigits: 1}).format(reviews.average)}</strong>
                <RatingStars rating={reviews.average} /></span>}</p></div>
          {owner ? <ProductReviewForm owner={owner} locale={product.locale} productId={product.id} review={ownReview} /> :
            <div className="review-actions"><p>{card('reviewSignIn')}</p><AccountControl checkout /></div>}
        </section>
        {reviews.items.map(review => <article key={review.id} className="review-panel" data-public-review>
          <ReviewContent review={review} locale={product.locale} /></article>)}
        <ReviewPagination page={reviews.page} pages={reviews.pages} product />
        </div>} />
  </StoreShell>;
}
