'use client';

import {useTranslations} from 'next-intl';
import {useState} from 'react';
import {Sparkles} from 'lucide-react';
import {Link} from '@/i18n/navigation';
import {formatMoney, formatProductSaving} from '@/i18n/format';
import type {StoreLocale} from '@/i18n/routing';
import {cardOffer, type CardData} from '@/lib/catalog-query';
import {CardPurchase} from './card-purchase';
import {CardCompare} from './card-compare';
import {CardWish} from './card-wish';
import {CardPhoto} from './card-photo';
import {RatingStars} from './rating-stars';
import {Carousel} from './carousel';
import {QuantityOffer} from './quantity-offer';

export function ProductCard({product, locale, deferPhotos = false}: {product: CardData; locale: StoreLocale; deferPhotos?: boolean}) {
  const t = useTranslations('ProductCard');
  const {first, range, quantityPrice, quantityRange} = cardOffer(product);
  const price = first?.price && formatMoney(locale, first.price);
  const saving = first && formatProductSaving(locale, first.regular, first.price);
  const [browsePhotos, setBrowsePhotos] = useState(false);
  const photos = product.images.slice(0, 3).map((image, index) =>
    <CardPhoto key={image.url + index} image={image} deferred={(deferPhotos || index > 0) && !browsePhotos} fallback={t('noPhoto')} />);
  const reviewLabel = product.rating === null ? t('leaveReview') : t('reviewCount', {count: product.reviewCount});
  return <article className="product-card" data-product={product.slug}>
    <div className="relative">
      {photos.length > 1 ? <Carousel mode="photos" label={t('photos', {name: product.name})}
        onPhotoIntent={() => setBrowsePhotos(true)}>{photos}</Carousel> :
        photos[0] ?? <CardPhoto fallback={t('noPhoto')} />}
      {!product.inStock && <div className="pointer-events-none absolute inset-0 grid place-items-center bg-black/45">
        <span className="rounded-full bg-zinc-800 px-3 py-1 text-sm font-semibold text-white">{t('soldOut')}</span>
      </div>}
      {product.isNew && <Link className="card-new" href={{pathname: '/catalog', query: {new: '1'}}}
        prefetch={false} aria-label={t('newArrivalLink')}>
        <Sparkles size={14} aria-hidden="true" />{t('newArrival')}
      </Link>}
      <CardPurchase product={product} locale={locale} />
      <CardWish id={product.id} name={product.name} />
    </div>
    <div className="card-copy">
      <h3 className="card-title"><Link prefetch={false} href={'/p/' + product.slug}
        className="hover:text-store-link"><span>{product.name}</span></Link></h3>
      <p className="card-prices">
        <span className="card-price">{price ? range ? t('from', {price}) : price : t('unpriced')}</span>
        {first?.regular && saving && <span className="card-discount">
          <del>{formatMoney(locale, first.regular)}</del>
          <span className="card-saving">−{saving}</span>
        </span>}
      </p>
      {quantityPrice && <QuantityOffer price={formatMoney(locale, quantityPrice, {hideZeroFraction: true})} range={quantityRange} />}
      <div className="card-reviews">
        <RatingStars rating={product.rating} />
        <Link prefetch={false} href={'/p/' + product.slug + '#reviews'} className="underline underline-offset-2"
          aria-label={(product.rating === null ? reviewLabel : t('rating', {value: new Intl.NumberFormat(locale, {maximumFractionDigits: 1}).format(product.rating), count: product.reviewCount})) + ' · ' + product.name}>
          {reviewLabel}
        </Link>
      </div>
    </div>
    <div className="card-specs">
      <CardCompare slug={product.slug} name={product.name} />
      {!!product.specs?.length && <dl>
        {product.specs.map(({code, name, label}) => <div key={code}>
          <dt>{name}</dt><dd>{label}</dd>
        </div>)}
      </dl>}
    </div>
  </article>;
}
