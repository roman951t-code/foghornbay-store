'use client';

import Image from 'next/image';
import {useRef, useState} from 'react';
import {ChevronDown, ImageOff} from 'lucide-react';
import {useTranslations} from 'next-intl';
import {Link} from '@/i18n/navigation';
import {formatMoney, formatProductSaving} from '@/i18n/format';
import type {StoreLocale} from '@/i18n/routing';
import type {ReviewHistoryEntry} from '@/lib/reviews';
import {AccountControl} from '@/components/auth/account-control';
import {useStoreSession} from '@/components/auth/session-provider';
import {ProductReviewForm} from '@/components/catalog/product-review-form';
import {VariantSummary} from '@/components/catalog/variant-summary';
import {AccountNavigation} from './account-navigation';
import {CabinetEmpty} from './cabinet-empty';
import {ReviewContent} from './review-content';
import {CabinetPagination} from './cabinet-pagination';
import './reviews.css';
import './cabinet-collections.css';

export function ReviewHistory({owner, locale, history, size}: {owner: string | null; locale: StoreLocale; size: number;
  history: {items: ReviewHistoryEntry[]; page: number; pages: number} | null}) {
  const {session} = useStoreSession();
  const title = useRef<HTMLHeadingElement>(null);
  const [removed, setRemoved] = useState(false);
  const t = useTranslations('Reviews');
  const c = useTranslations('ProductCard');
  const own = owner && session.status === 'authenticated' && session.user.id === owner && history;
  return <article className="cabinet-collection"><h1 ref={title} tabIndex={-1} className={own ? 'sr-only' : 'text-page-title'}>{t('title')}</h1>
    {own ? <>
      <AccountNavigation current="reviews" />
      <p role="status" className="empty:hidden">{removed && c('reviewDeleted')}</p>
      {history.items.length === 0 && <CabinetEmpty tab="reviews" title={t('empty')} />}
      {history.items.map(review => {
        const p = review.product;
        const price = p?.price && formatMoney(locale, p.price);
        const saving = p && formatProductSaving(locale, p.regular, p.price);
        return <details key={review.id} className="cabinet-review">
          <summary><span className="cabinet-review-photo">{p?.image ? <Image src={p.image} alt="" width={114} height={114} unoptimized /> : <ImageOff aria-hidden="true" />}</span>
            <span className="cabinet-review-product">{p ? <>
              <Link href={'/p/' + p.slug + '?sku=' + encodeURIComponent(p.sku) + '#reviews'}>{p.name}</Link>
              <VariantSummary label={p.variantLabel} sku={p.sku} />
            </> : t('unavailable')}
              {price && <span className="cabinet-review-price">{p.fromPrice ? c('from', {price}) : price}
                {p.regular && saving && <><del>{formatMoney(locale, p.regular)}</del><b className="card-saving">−{saving}</b></>}</span>}</span>
            <ChevronDown aria-hidden="true" className="review-chevron" /></summary>
          <div className="cabinet-review-body">
            <div className="cabinet-review-byline"><span>{session.user.name.trim() || t('byYou')}</span><small>{t(review.status)}</small></div>
            <ReviewContent review={review} locale={locale}>
              <ProductReviewForm owner={owner} productId={review.productId} locale={locale} review={review} onDeleted={() => setRemoved(true)} fallbackFocus={title} />
            </ReviewContent>
          </div></details>;
      })}
      {history.items.length > 0 && <CabinetPagination label={t('pages')} page={history.page} pages={history.pages} size={size} />}
    </> : <section className="profile-panel grid justify-items-start gap-3"><p>{t('signIn')}</p><AccountControl checkout /></section>}
  </article>;
}
