import {useTranslations} from 'next-intl';
import {quantityOfferMinimum, quantityOfferPercent} from '@/lib/pricing/basket';

export function QuantityOffer({price, range = false}: {price: string; range?: boolean}) {
  const t = useTranslations('ProductCard');
  const count = quantityOfferMinimum;
  return <span className="quantity-offer" title={t('quantityHint', {count})}>
    <span className="quantity-rate card-saving">−{quantityOfferPercent}%</span>
    <span className="quantity-price">{range ? t('from', {price}) : price}</span>
    <span aria-hidden="true">{t('quantityMinimum', {count})}</span>
    <span className="sr-only">{t('quantityHint', {count})}</span>
  </span>;
}
