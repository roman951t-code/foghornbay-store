import {Suspense} from 'react';
import {Shape} from '@/components/ui/loading';
import {ButtonIcon, buttonVariants} from '@/components/ui/button';
import {publicMetadata} from '@/lib/store-seo';
import {StoreImage} from '@/components/ui/store-image';
import {FiTruck} from '@/components/ui/store-icons';
import {CloudOff, Undo2} from 'lucide-react';
import {hasLocale} from 'next-intl';
import {getTranslations, setRequestLocale} from 'next-intl/server';
import {notFound} from 'next/navigation';
import {StoreShell} from '@/components/store-shell';
import {NewsletterPanel} from '@/components/account/newsletter-panel';
import {PersonalHome} from '@/components/account/personal-home';
import {ProductRail} from '@/components/catalog/product-rail';
import {HomeCatalog} from '@/components/home-catalog';
import {HomePromotions, LaterPromotionPhoto} from '@/components/home-promotions';
import {Link} from '@/i18n/navigation';
import {routing, storePath, type StoreLocale} from '@/i18n/routing';
import {cardData, promotionalSelection} from '@/lib/catalog-query';
import {getCatalogDirectory} from '@/server/catalog/category-tree';
import {getPublicHomeFeatures, type HomeHighlights} from '@/server/content/public-content';
import {CatalogConnectionError} from '@/server/db/catalog-pool';
import {storeSignal} from '@/server/diagnostics/store-signal';
import {getCatalogDatabase} from '@/server/catalog/publication';
import '@/components/home.css';

export const dynamic = 'force-dynamic';

export async function generateMetadata({params, searchParams}: {
  params: Promise<{locale: string}>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({locale, namespace: 'Home'});
  return publicMetadata(locale, '/', {
    title: t('browserTitle'), description: t('description'), hasQuery: Object.keys(await searchParams).length > 0
  });
}

export default async function Home({params}: {params: Promise<{locale: string}>}) {
  const {locale} = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const [t, directoryText] = await Promise.all([getTranslations('Home'), getTranslations('Directory')]);
  const db = await getCatalogDatabase().catch(error => {
    if (error instanceof CatalogConnectionError) return null;
    throw error;
  });
  if (!db) {
    // A fresh document retries publication and pricing. Do not seed a stale
    // catalog, start personalized requests or treat an outage as an empty store.
    return <StoreShell scope="home">
      <section data-catalog-unavailable className="recovery-panel my-6" aria-labelledby="recovery-title">
        <span className="grid size-14 place-items-center rounded-full bg-primary text-primary-foreground">
          <CloudOff aria-hidden="true" />
        </span>
        <h1 id="recovery-title">{directoryText('unavailable')}</h1>
        <p role="status">{t('retryCatalog')}</p>
        <div className="recovery-actions">
          <a className={buttonVariants()} href={storePath(locale, '/')}>
            <ButtonIcon action="retry" />{directoryText('retry')}
          </a>
          <Link className={buttonVariants({variant: 'outline'})} href="/catalog">
            <ButtonIcon action="catalog" />{t('browse')}
          </Link>
        </div>
      </section>
    </StoreShell>;
  }
  const highlights = Promise.withResolvers<HomeHighlights>();
  const features = getPublicHomeFeatures(db, locale, new Date(), highlights.resolve).catch(() => {
    // A failed promotion read must settle the first screen as well as the remaining rows.
    storeSignal('HOME_CONTENT_UNAVAILABLE');
    highlights.resolve({promotions: [], promotional: []});
    return null;
  });
  const [directory, {promotions: slides, promotional}] = await Promise.all([
    getCatalogDirectory(db, locale).catch(() => null), highlights.promise
  ]);
  const defaultImage = directory?.defaultImage ?? null;
  const promotions = slides.length ? slides : [{
    slug: 'catalog', title: t('title'), description: directory && !directory.hasProducts ? t('empty') : '',
    image: defaultImage, action: {label: t('browse'), collectionSlug: null}
  }];

  return <StoreShell scope="home">
    <h1 className="sr-only">{t('title')}</h1>
    <HomeCatalog locale={locale} categories={directory?.categories ?? []} readAt={directory?.readAt}>
      <HomePromotions>{promotions.map((promo, i) => {
        const target = promo.action.collectionSlug;
        const photo = promo.image ?? defaultImage;
        const image = photo && <StoreImage src={photo} alt="" draggable={false} fill preload={i === 0} className="-z-2 object-cover"
          sizes="(min-width: 1440px) 400px, (min-width: 1100px) min(50vw - 160px, 600px), (min-width: 768px) calc(100vw - 326px), (min-width: 690px) 50vw, calc(100vw - 3rem)" />;
        return <article key={promo.slug} className="home-promo" data-promo={promo.slug}>
          {i < 3 ? image : <LaterPromotionPhoto>{image}</LaterPromotionPhoto>}
          <div className="home-promo-copy"><h2>{promo.title}</h2>{promo.description && <p>{promo.description}</p>}
            <Link draggable={false} href={target ? {pathname: '/catalog', query: {collection: target}} : '/catalog'}>
              <ButtonIcon action={target ? 'next' : 'catalog'} />{target ? promo.action.label : t('browse')}</Link>
          </div>
        </article>;
      })}</HomePromotions>
    </HomeCatalog>
    <section aria-label={t('storeServices')} className="mt-4 flex flex-wrap items-center justify-between gap-x-4 rounded-md border bg-surface px-4 text-sm">
      <Link className="inline-flex min-h-control items-center gap-2 text-store-link hover:underline" href="/shipping-terms">
        <FiTruck aria-hidden="true" size={18} />{t('shipping')}</Link>
      <Link className="inline-flex min-h-control items-center gap-2 text-store-link hover:underline" href="/return-refund">
        <Undo2 aria-hidden="true" size={18} />{t('returns')}</Link>
    </section>
    {promotional.length > 0 && <ProductRail id="promotional-products"
      title={directoryText('promotional')} href={{pathname: '/catalog', query: promotionalSelection}}
      products={promotional.map(cardData)} locale={locale} />}
    <Suspense fallback={<div aria-hidden="true" className="product-rail"><Shape className="h-96" /></div>}>
      <HomeRails locale={locale} data={features} />
    </Suspense>
    <PersonalHome locale={locale} />
    <NewsletterPanel />
  </StoreShell>;
}

async function HomeRails({locale, data}: {
  locale: StoreLocale;
  data: Promise<Awaited<ReturnType<typeof getPublicHomeFeatures>> | null>;
}) {
  const features = await data;
  if (!features) {
    const t = await getTranslations('Home');
    return <p role="status" className="mt-4 text-muted-foreground">{t('unavailable')}</p>;
  }
  return features.rails.map((rail, index) => <ProductRail key={rail.slug} id={'collection-' + rail.slug} title={rail.title}
    deferPhotos={features.promotional.length > 0 || index > 0}
    href={{pathname: '/catalog', query: {collection: rail.slug}}} products={rail.products.map(cardData)} locale={locale} />);
}
