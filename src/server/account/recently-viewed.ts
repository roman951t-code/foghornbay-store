import 'server-only';
import type {Prisma, PrismaClient, StoreLocale} from '@/generated/prisma/client';
import {parseCatalogQuery} from '@/lib/catalog-query';
import {queryListing} from '@/server/catalog/listing';
import {publishedProduct} from '@/server/catalog/published-product';

type Database = Pick<PrismaClient, '$transaction'>;
export const historyLimit = 32;
const newestFirst = [{viewedAt: 'desc'}, {productId: 'asc'}] satisfies Prisma.RecentlyViewedProductOrderByWithRelationInput[];

// Visits and clears in different tabs must agree on the same order for this login.
async function lockHistory(tx: Prisma.TransactionClient, owner: string) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${owner} FOR UPDATE`;
}

export function recordProductView(db: Database, owner: string, productId: string, locale: StoreLocale) {
  return db.$transaction(async tx => {
    await lockHistory(tx, owner);
    const product = await tx.product.findFirst({where: {id: productId, ...publishedProduct(locale)}, select: {id: true}});
    if (!product) return;
    // Database timestamps have millisecond precision. Keep two visits in the same tick ordered.
    await tx.$executeRaw`
      INSERT INTO "RecentlyViewedProduct" ("userId", "productId", "viewedAt")
      SELECT ${owner}, ${product.id}::uuid, greatest(clock_timestamp(), max("viewedAt") + interval '1 millisecond')
      FROM "RecentlyViewedProduct" WHERE "userId" = ${owner}
      ON CONFLICT ("userId", "productId") DO UPDATE SET "viewedAt" = excluded."viewedAt"`;
    const overflow = await tx.recentlyViewedProduct.findMany({where: {userId: owner}, orderBy: newestFirst,
      skip: historyLimit, select: {productId: true}});
    if (overflow.length) await tx.recentlyViewedProduct.deleteMany({
      where: {userId: owner, productId: {in: overflow.map(item => item.productId)}}
    });
  });
}

export function clearProductViews(db: Database, owner: string) {
  return db.$transaction(async tx => {
    await lockHistory(tx, owner);
    await tx.recentlyViewedProduct.deleteMany({where: {userId: owner}});
  });
}

export function getRecentlyViewed(db: Database, owner: string, locale: StoreLocale) {
  return db.$transaction(async tx => {
    const views = await tx.recentlyViewedProduct.findMany({where: {userId: owner}, orderBy: newestFirst,
      take: historyLimit, select: {productId: true}});
    if (!views.length) return {hasHistory: false, products: []};
    const productIds = views.map(view => view.productId);
    const listing = await queryListing(tx, locale, parseCatalogQuery({perPage: String(historyLimit)}), {productIds});
    const cards = new Map(listing.products.map(card => [card.id, card]));
    return {hasHistory: true, products: productIds.flatMap(id => cards.get(id) ?? [])};
  }, {isolationLevel: 'RepeatableRead'});
}
