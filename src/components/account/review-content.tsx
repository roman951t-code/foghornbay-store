import type {ReactNode} from 'react';
import {useTranslations} from 'next-intl';
import {RatingStars} from '@/components/catalog/rating-stars';
import {FiMessageSquare, FiMinusCircle, FiPlusCircle} from '@/components/ui/store-icons';
import {formatStoreDate} from '@/i18n/format';
import type {StoreLocale} from '@/i18n/routing';
import type {ReviewText} from '@/lib/reviews';

const sections = [
  ['advantages', FiPlusCircle], ['disadvantages', FiMinusCircle], ['comment', FiMessageSquare]
] as const;

export function ReviewContent({review, locale, children}: {review: ReviewText; locale: StoreLocale; children?: ReactNode}) {
  const t = useTranslations('Reviews');
  const rating = new Intl.NumberFormat(locale).format(review.rating);
  return <div className="review-content">
    <div className="review-meta">
      <span><RatingStars rating={review.rating} /> <strong>{rating} / 5</strong></span>
      <time dateTime={review.createdAt.toISOString()}>{formatStoreDate(locale, review.createdAt)}</time>
    </div>
    {children}
    <dl>
      {sections.map(([key, Icon]) => review[key] && <div key={key} data-section={key}>
        <dt><Icon aria-hidden="true" />{t(key)}</dt>
        <dd lang={review.locale}>{review[key]}</dd>
      </div>)}
    </dl>
  </div>;
}
