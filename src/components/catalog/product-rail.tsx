import {useTranslations} from 'next-intl';
import type {ComponentProps} from 'react';
import {Link} from '@/i18n/navigation';
import type {StoreLocale} from '@/i18n/routing';
import {cardData, type CatalogProduct} from '@/lib/catalog-query';
import {Carousel} from './carousel';
import {ProductCard} from './product-card';

import './product-rail.css';

export function ProductRail({id, title, href, products, locale}: {
  id: string; title: string; href?: ComponentProps<typeof Link>['href']; products: CatalogProduct[]; locale: StoreLocale;
}) {
  const t = useTranslations('ProductCard');
  return <section aria-labelledby={id} aria-roledescription={t('carousel')} className="product-rail">
    <Carousel mode="rail" heading={<h2 id={id}>{href ? <Link href={href} prefetch={false}>{title}</Link> : title}</h2>}>{products.map(product =>
      <div key={product.id} className="rail-slide"><ProductCard product={cardData(product)} locale={locale} /></div>)}</Carousel>
  </section>;
}
