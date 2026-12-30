import 'server-only';
import {savedBatchSize} from '@/lib/wishlist-pages';
import type {Prisma, PrismaClient, StoreLocale} from '@/generated/prisma/client';
import type {CatalogQuery} from '@/lib/catalog-query';
import {queryListing} from '@/server/catalog/listing';
import {publishedProduct} from '@/server/catalog/published-product';

export function getSharedWishlist(db: Pick<PrismaClient, '$transaction'>, locale: StoreLocale, productSlugs: string[],
  query: CatalogQuery) {
  return db.$transaction(tx => queryListing(tx, locale, query, {productSlugs, sortByCardOffer: true}),
    {isolationLevel: 'RepeatableRead'});
}

export function updateWishlist(db: Pick<PrismaClient, '$transaction'>, userId: string, add: string[], remove: string[],
  locale?: StoreLocale, acknowledgeOnly = false) {
  if (add.length + remove.length > savedBatchSize) throw new RangeError('Too many saved products');
  return db.$transaction(async tx => {
    if (remove.length) await tx.wishlistItem.deleteMany({where: {customer: {userId}, productId: {in: remove}}});
    if (add.length) {
      const products = await tx.product.findMany({where: {id: {in: add}, ...(locale ? publishedProduct(locale) :
        {status: 'PUBLISHED', translations: {some: {}}} as const)}, select: {id: true}});
      if (products.length) {
        await tx.customer.createMany({data: {userId}, skipDuplicates: true});
        const customer = await tx.customer.findUniqueOrThrow({where: {userId}, select: {id: true}});
        await tx.wishlistItem.createMany({data: products.map(({id}) => ({customerId: customer.id, productId: id})), skipDuplicates: true});
      }
    }
    // A transfer needs only the committed membership of its own batch.
    return savedIds(tx, userId, undefined, acknowledgeOnly ? [...add, ...remove] : undefined);
  });
}

export async function savedIds(db: Pick<Prisma.TransactionClient, 'wishlistItem'>, userId: string, after?: string, batch?: string[]) {
  const items = await db.wishlistItem.findMany({
    where: {customer: {userId}, productId: {gt: after, in: batch}},
    orderBy: {productId: 'asc'}, take: savedBatchSize, select: {productId: true}
  });
  return items.map(item => item.productId);
}

export async function savedLinks(db: Pick<Prisma.TransactionClient, 'product'>, locale: StoreLocale, userId: string,
  after?: string) {
  const links = await db.product.findMany({
    where: {wishlistEntries: {some: {customer: {userId}}}, ...publishedProduct(locale), variants: {some: {}}, slug: {gt: after}},
    orderBy: {slug: 'asc'}, take: savedBatchSize, select: {slug: true}
  });
  return links.map(row => row.slug);
}

export async function getWishlistPage(db: Pick<PrismaClient, '$transaction'>, locale: StoreLocale, userId: string | null,
  guestIds: string[], query: CatalogQuery) {
  if (guestIds.length > savedBatchSize) throw new RangeError('Too many saved products');
  return db.$transaction(async tx => {
    const ids = [...new Set(guestIds)];
    const owner = {customer: {userId}};
    const published = {...publishedProduct(locale), variants: {some: {}}};
    const total = userId === null ? ids.length : await tx.wishlistItem.count({where: owner});
    const pages = Math.max(1, Math.ceil(total / query.perPage));
    const page = Math.min(query.page, pages);
    const start = (page - 1) * query.perPage;
    const scope = userId === null ? {productIds: ids} : {wishlistOwner: userId};
    const listing = await queryListing(tx, locale, {...query, page}, {...scope, sortByCardOffer: true});
    const cards = start >= listing.total ? [] : listing.products;
    const skip = Math.max(0, start - listing.total);
    const take = query.perPage - cards.length;
    if (userId !== null) {
      const missing = take ? await tx.wishlistItem.findMany({
        where: {...owner, product: {isNot: published}}, orderBy: {productId: 'asc'}, skip, take, select: {productId: true}
      }) : [];
      return {page, pages, cards, missing: missing.map(item => item.productId), slugs: await savedLinks(tx, locale, userId)};
    }
    const available = await tx.product.findMany({where: {id: {in: ids}, ...published}, take: savedBatchSize,
      select: {id: true, slug: true}, orderBy: {slug: 'asc'}});
    const visible = new Set(available.map(item => item.id));
    const missing = ids.filter(id => !visible.has(id)).sort().slice(skip, skip + take);
    return {page, pages, cards, missing, slugs: available.map(item => item.slug)};
  }, {isolationLevel: 'RepeatableRead'});
}
