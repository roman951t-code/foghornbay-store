'use client';

import {useTranslations} from 'next-intl';
import {useEffect, useRef, useState, type ComponentProps} from 'react';
import {Link} from '@/i18n/navigation';
import type {StoreLocale} from '@/i18n/routing';
import type {CardData} from '@/lib/catalog-query';
import {Carousel} from './carousel';
import {ProductCard} from './product-card';

import './product-rail.css';

export function ProductRail({id, title, href, products, locale, deferPhotos = false}: {
  id: string; title: string; href?: ComponentProps<typeof Link>['href']; products: CardData[]; locale: StoreLocale;
  deferPhotos?: boolean;
}) {
  const t = useTranslations('ProductCard');
  const section = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  const deferred = deferPhotos && !near;
  // Keep links, prices and slide geometry in the server HTML. One observer serves the whole row.
  useEffect(() => {
    if (!deferred || !section.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setNear(true);
    }, {rootMargin: '600px 0px'});
    observer.observe(section.current);
    return () => observer.disconnect();
  }, [deferred]);
  return <section ref={section} aria-labelledby={id} aria-roledescription={t('carousel')} className="product-rail"
    onFocusCapture={deferred ? () => setNear(true) : undefined}>
    <Carousel mode="rail" heading={<h2 id={id}>{href ? <Link href={href} prefetch={false}>{title}</Link> : title}</h2>}>{products.map(product =>
      <div key={product.id} className="rail-slide"><ProductCard product={product} locale={locale} deferPhotos={deferred} /></div>)}</Carousel>
  </section>;
}
