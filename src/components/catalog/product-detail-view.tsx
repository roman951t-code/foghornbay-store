'use client';

import type {ReactNode} from 'react';
import {useSearchParams} from 'next/navigation';
import {FaTruck, FiShoppingCart, FiTrash2, RiBankCardFill} from '@/components/ui/store-icons';
import {RatingStars} from './rating-stars';
import {useTranslations} from 'next-intl';
import {ButtonIcon, Button} from '@/components/ui/button';
import {Spinner} from '@/components/ui/loading';
import {Link} from '@/i18n/navigation';
import type {Money} from '@/lib/pricing/money';
import {deliveryCarriers, demoRatesUsd} from '@/lib/delivery';
import {CardCompare} from './card-compare';
import {CardWish} from './card-wish';
import {FindSimilarLink} from './find-similar-link';
import {ProductShare} from './product-share';
import {QuantityOffer} from './quantity-offer';
import {ProductTabs} from './product-tabs';
import {useProductCart} from './use-product-cart';

type Variant = {
  offer: {price: Money | null; regular: Money | null}; id: string; sku: string; stock: number; label: string | null;
  price: string | null; regular: string | null; saving: string | null; quantityPrice?: string;
};
type Props = {
  id: string; slug: string; name: string; description: string; categoryHref?: string;
  variants: Variant[]; variantDimension: string | null; defaultId: string | null; rateDate: {iso: string; label: string} | null;
  rating: number | null; reviewLabel: string;
  image?: {url: string; alt: string}; gallery: ReactNode; recommendations: ReactNode; specifications: ReactNode; reviews: ReactNode;
};

export function ProductDetailView({id, slug, name, description, categoryHref, variants, variantDimension, defaultId, rateDate, rating, reviewLabel,
  image, gallery, recommendations, specifications, reviews}: Props) {
  const query = useSearchParams();
  const selected = variants.find(v => v.sku === query.get('sku')) ?? variants.find(v => v.id === defaultId) ?? variants[0];
  const t = useTranslations('ProductDetail');
  const carriers = useTranslations('Carriers');
  const card = useTranslations('ProductCard');
  const catalog = useTranslations('Catalog');
  const store = useTranslations('Store');
  const {membership, change, contains, pending, feedback, clearFeedback, reload} = useProductCart();
  const price = selected?.price ?? card('unpriced');
  const inCart = Boolean(selected && contains(selected.id));
  const inStock = (selected?.stock ?? 0) > 0;
  const showSimilar = !inStock && !inCart;
  const available = inCart || (inStock && Boolean(selected?.price));
  const retry = membership === 'failed';
  const CartIcon = inCart ? FiTrash2 : FiShoppingCart;
  function select(sku: string) {
    clearFeedback();
    const url = new URL(window.location.href);
    url.searchParams.set('sku', sku);
    window.history.replaceState(null, '', url);
  }
  const buy = showSimilar ? (
    <FindSimilarLink categoryHref={categoryHref} />
  ) : (
    <Button className="detail-purchase" aria-busy={Boolean(pending)} aria-pressed={retry ? undefined : inCart}
      disabled={membership === 'loading' || Boolean(pending) || (!retry && !available)} onClick={() => {
        if (retry) void reload();
        else if (selected && available) void change(selected.id, !inCart, selected.offer);
      }}>
      {pending ? <Spinner /> : retry ? <ButtonIcon action="retry" /> : <CartIcon className="size-5 shrink-0" aria-hidden="true" />}
      {retry ? t('reloadCart') : card(pending ?? (inCart ? 'remove' : 'confirm'))}
    </Button>
  );

  const about = <>
    <div className="detail-overview">
      {gallery}
      <section aria-label={t('purchase')} className="detail-offer">
        <h2>{name}</h2>
        <div className="detail-meta">
          <span className="detail-stock" data-available={inStock} aria-live="polite">
            {inStock ? t('stock', {count: selected.stock}) : card('soldOut')}
          </span>
          <div className="detail-actions">
            <ProductShare image={image} name={name} sku={selected?.sku} />
            <CardWish id={id} name={name} placement="detail" />
            <CardCompare slug={slug} name={name} placement="detail" />
          </div>
          {selected && <span className="detail-code">{t('sku', {sku: selected.sku})}</span>}
        </div>
        {variants.length > 1 && <fieldset className="detail-variants" disabled={Boolean(pending)}>
          <legend>{variantDimension ?? t('variant')}</legend>
          <div>{variants.map(v => <label key={v.id}>
            <input type="radio" name="product-sku" value={v.sku} checked={selected?.id === v.id}
              aria-label={v.label ? v.label + ' · ' + v.sku : v.sku} onChange={() => select(v.sku)} className="sr-only" />
            {v.label ?? v.sku}
          </label>)}</div>
        </fieldset>}
        <div className="detail-pricing" aria-live="polite" aria-atomic="true">
          <p><strong>{price}</strong>
            {selected?.regular && <del>{selected.regular}</del>}
            {selected?.saving && <span className="card-saving">−{selected.saving}</span>}</p>
          {selected?.quantityPrice && <QuantityOffer price={selected.quantityPrice} />}
          {selected?.price && rateDate && <p className="mt-1 text-sm text-muted-foreground">{catalog('exchangeRateUpdated')}{' '}
            <time dateTime={rateDate.iso}>{rateDate.label}</time></p>}
        </div>
        <a href="#reviews" className="detail-rating" aria-label={rating === null ? card('leaveReview') : reviewLabel}>
          <RatingStars rating={rating} /><span>{rating === null ? card('leaveReview') : reviewLabel}</span>
        </a>
        {buy}
        <p role="status" className="text-sm empty:hidden">{feedback && card(feedback)}</p>
        <div className="detail-services">
          <section className="detail-box">
            <h3>{t('payment')}</h3>
            <p className="detail-service-row"><RiBankCardFill aria-hidden="true" />{t('demoPayment')}</p>
          </section>
          <section className="detail-box">
            <h3><Link href="/return-refund">{store('returns')}</Link></h3>
            <p>{store('returnDetails')}</p>
          </section>
          <section className="detail-box detail-delivery">
            <h3><Link href="/shipping-terms">{store('delivery')}</Link></h3>
            <ul>{deliveryCarriers.map(value => <li className="detail-service-row" key={value}>
              <FaTruck aria-hidden="true" />{carriers(value)}
            </li>)}</ul>
            <div className="detail-delivery-rates">
              <h4>{t('demoRates')}</h4>
              <dl>{(['domestic', 'international'] as const).map(zone => <div key={zone}>
                <dt>{t(zone)}</dt><dd>{demoRatesUsd[zone]} USD</dd>
              </div>)}</dl>
            </div>
          </section>
        </div>
      </section>
    </div>
    <section className="detail-box detail-description">
      <h2>{t('description')}</h2>
      <p>{description}</p>
    </section>
    {recommendations}
  </>;
  return <>
    <ProductTabs panels={{about, specifications, reviews}} />
    <div className="detail-buy-bar" aria-label={showSimilar ? t('findSimilar') : t('quickBuy')} role="region">
      <div className="min-w-0 wrap-anywhere"><span className="block font-semibold">{price}</span>
        <span className="block text-xs">{selected?.sku}</span></div>{buy}
    </div>
  </>;
}
