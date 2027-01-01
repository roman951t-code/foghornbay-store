import 'server-only';
import {z} from 'zod';
import type {Prisma, PrismaClient, StoreLocale} from '@/generated/prisma/client';
import {informationPages} from '@/lib/information-pages';
import {campaignOnlyCollection, parseCatalogQuery, promotionalSelection, type CatalogProduct} from '@/lib/catalog-query';
import {queryListing} from '@/server/catalog/listing';
import {currencyForLocale} from '@/lib/pricing/money';
import {readExchangeRate} from '@/server/pricing/exchange-rates';
import {publishedProduct} from '@/server/catalog/published-product';

type ContentDatabase = Pick<Prisma.TransactionClient, 'contentPageTranslation' | 'collectionTranslation' | 'promotionTranslation'>;
const pageSections = z.array(z.object({anchor: z.string(), heading: z.string(), body: z.string()}));

function publishedTranslation(locale: StoreLocale, at: Date) {
  return {locale, publishedAt: {lte: at}};
}

function activeWindow(at: Date) {
  return {AND: [
    {OR: [{startsAt: null}, {startsAt: {lte: at}}]},
    {OR: [{endsAt: null}, {endsAt: {gt: at}}]}
  ]};
}

function availableCollection(locale: StoreLocale, at: Date) {
  return {...activeWindow(at), products: {some: {product: publishedProduct(locale)}}};
}

export async function listInformationPages(db: Pick<ContentDatabase, 'contentPageTranslation'>, locale: StoreLocale, at = new Date()) {
  const slugs = Object.keys(informationPages);
  const rows = await db.contentPageTranslation.findMany({
    where: {...publishedTranslation(locale, at), pageSlug: {in: slugs}}, select: {pageSlug: true, title: true}
  });
  return rows.sort((a, b) => slugs.indexOf(a.pageSlug) - slugs.indexOf(b.pageSlug))
    .map(row => ({slug: row.pageSlug, title: row.title}));
}

export async function getPublicPage(db: ContentDatabase, slug: string, locale: StoreLocale, at = new Date()) {
  const published = publishedTranslation(locale, at);
  const relatedLinks = {
    where: {relatedPage: {translations: {some: published}}},
    orderBy: [{sortOrder: 'asc'}, {relatedSlug: 'asc'}],
    select: {relatedPage: {select: {translations: {
      where: published, select: {pageSlug: true, title: true}
    }}}}
  } satisfies Prisma.ContentPageLinkFindManyArgs;
  const page = await db.contentPageTranslation.findUnique({
    where: {pageSlug_locale: {pageSlug: slug, locale}, publishedAt: published.publishedAt},
    select: {title: true, sections: true, updatedAt: true, page: {select: {related: relatedLinks, translations: {
      where: publishedTranslation(locale === 'uk' ? 'en' : 'uk', at), select: {locale: true}
    }}}}
  });
  if (!page) return null;
  const related = page.page.related.flatMap(link =>
    link.relatedPage.translations.map(translation => ({slug: translation.pageSlug, title: translation.title}))
  );
  return {slug, title: page.title, sections: pageSections.parse(page.sections), updatedAt: page.updatedAt,
    hasAlternate: page.page.translations.length > 0, related};
}

export async function listPublicCollections(db: ContentDatabase, locale: StoreLocale, at = new Date()) {
  const rows = await db.collectionTranslation.findMany({
    where: {...publishedTranslation(locale, at), collection: availableCollection(locale, at)},
    select: {collectionSlug: true, title: true, description: true},
    orderBy: [{collection: {sortOrder: 'asc'}}, {collectionSlug: 'asc'}]
  });
  return rows.map(row => ({slug: row.collectionSlug, title: row.title, description: row.description}));
}

export async function listPublicPromotions(db: ContentDatabase, locale: StoreLocale, at = new Date(), take?: number) {
  const published = publishedTranslation(locale, at);
  const targetCollection = {
    where: {...availableCollection(locale, at), translations: {some: published}},
    select: {slug: true, products: {
      where: {product: {...publishedProduct(locale), media: {some: {}}}},
      orderBy: [{sortOrder: 'asc'}, {productId: 'asc'}], take: 1,
      select: {product: {select: {media: {orderBy: [{sortOrder: 'asc'}, {id: 'asc'}], take: 1, select: {url: true}}}}}
    }}
  } satisfies Prisma.CollectionDefaultArgs & {where: Prisma.CollectionWhereInput};
  const rows = await db.promotionTranslation.findMany({
    where: {...published, promotion: activeWindow(at)}, take,
    orderBy: [{promotion: {sortOrder: 'asc'}}, {promotionSlug: 'asc'}],
    select: {
      promotionSlug: true, title: true, description: true, actionLabel: true,
      promotion: {select: {collection: targetCollection}}
    }
  });
  return rows.map(row => ({
    slug: row.promotionSlug, title: row.title, description: row.description,
    image: row.promotion.collection?.products[0]?.product.media[0]?.url ?? null,
    action: {label: row.actionLabel, collectionSlug: row.promotion.collection?.slug ?? null}
  }));
}

export type HomeHighlights = {
  promotions: Awaited<ReturnType<typeof listPublicPromotions>>;
  promotional: CatalogProduct[];
};

export function getPublicHomeFeatures(db: Pick<PrismaClient, '$transaction'>, locale: StoreLocale, at = new Date(),
  onHighlights?: (highlights: HomeHighlights) => void) {
  return db.$transaction(async tx => {
    const promotions = await listPublicPromotions(tx, locale, at, 8);
    // Keep the banner and first rail in the initial HTML. The editorial rows can
    // stream later, but must use the same offer, publication and exchange-rate snapshot.
    const rail = {fx: currencyForLocale(locale) === 'UAH' ? await readExchangeRate(tx) : null};
    const promotional = promotions.length
      ? await queryListing(tx, locale, parseCatalogQuery({...promotionalSelection, perPage: '10'}), {at, rail})
      : [];
    onHighlights?.({promotions, promotional});

    // Filter before either limit. Keep all variants of a product that has stock.
    const member = {product: {...publishedProduct(locale), variants: {some: {stock: {gt: 0}}}}};
    const collections = await tx.collectionTranslation.findMany({
      where: {...publishedTranslation(locale, at), collectionSlug: {not: campaignOnlyCollection},
        collection: {...activeWindow(at), products: {some: member}}},
      orderBy: [{collection: {sortOrder: 'asc'}}, {collectionSlug: 'asc'}], take: 4,
      select: {collectionSlug: true, title: true, collection: {select: {products: {
        where: member, orderBy: [{sortOrder: 'asc'}, {productId: 'asc'}],
        take: 10, select: {productId: true}
      }}}}
    });
    // Read shared cards once, then restore each collection's editorial order.
    const productIds = [...new Set(collections.flatMap(row => row.collection.products.map(member => member.productId)))];
    const products = productIds.length ? await queryListing(tx, locale,
      parseCatalogQuery({perPage: String(productIds.length)}), {productIds, rail}) : [];
    const cards = new Map(products.map(product => [product.id, product]));
    const rails = collections.map(row => ({
      slug: row.collectionSlug, title: row.title,
      products: row.collection.products.flatMap(member => cards.get(member.productId) ?? [])
    })).filter(rail => rail.products.length > 0);
    return {promotions, rails, promotional};
  }, {isolationLevel: 'RepeatableRead'});
}
