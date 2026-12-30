import 'server-only';
import {z} from 'zod';
import type {Prisma, PrismaClient, StoreLocale} from '@/generated/prisma/client';
import {cabinetPageSize} from '@/lib/cabinet-pages';
import {cardOffer, parseCatalogQuery} from '@/lib/catalog-query';
import {queryListing} from '@/server/catalog/listing';
import {publishedProduct} from '@/server/catalog/published-product';

type ReviewDatabase = Pick<Prisma.TransactionClient, 'review'>;
const recordId = z.uuid();
const optionalNote = z.string().trim().max(200).transform(text => text || null).nullish();
const reviewInput = z.object({
  locale: z.enum(['uk', 'en']),
  rating: z.number().min(1).max(5).multipleOf(0.5),
  comment: z.string().trim().min(5).max(500),
  advantages: optionalNote,
  disadvantages: optionalNote
}).strict();

const reviewEdit = reviewInput.partial().refine(fields => Object.values(fields).some(value => value !== undefined),
  'Choose at least one review field to update');

export type ReviewInput = z.input<typeof reviewInput>;
export type ReviewEdit = z.input<typeof reviewEdit>;

function actor(userId: string) {
  if (typeof userId !== 'string' || !userId.trim()) throw new Error('UNAUTHENTICATED');
  return {userId};
}

const publicFields = {
  id: true, locale: true, ratingHalfSteps: true, comment: true, advantages: true,
  disadvantages: true, createdAt: true, updatedAt: true
} satisfies Prisma.ReviewSelect;

const ownFields = {...publicFields, status: true, productId: true} satisfies Prisma.ReviewSelect;

const newestFirst = [{createdAt: 'desc'}, {id: 'desc'}] satisfies Prisma.ReviewOrderByWithRelationInput[];

function withRating<T extends {ratingHalfSteps: number}>({ratingHalfSteps, ...fields}: T) {
  return {...fields, rating: ratingHalfSteps / 2};
}

export async function createOwnReview(db: ReviewDatabase, userId: string, productId: string, input: ReviewInput) {
  const owner = actor(userId);
  const {rating, ...fields} = reviewInput.parse(input);
  return db.review.create({
    data: {
      ...fields, ratingHalfSteps: rating * 2, status: 'PUBLISHED',
      customer: {connect: owner},
      product: {connect: {...publishedProduct(fields.locale), id: recordId.parse(productId)}}
    },
    select: {id: true}
  });
}

export async function updateOwnReview(db: ReviewDatabase, userId: string, reviewId: string, input: ReviewEdit, seen?: Date) {
  const owner = actor(userId);
  const {rating, ...fields} = reviewEdit.parse(input);
  const result = await db.review.updateMany({
    where: {id: recordId.parse(reviewId), customer: owner, updatedAt: seen},
    data: {...fields, ratingHalfSteps: rating === undefined ? undefined : rating * 2,
      // A second edit can arrive within the same millisecond as the first one.
      updatedAt: seen ? new Date(Math.max(Date.now(), seen.getTime() + 1)) : undefined}
  });
  return result.count === 1;
}

export async function deleteOwnReview(db: ReviewDatabase, userId: string, reviewId: string, seen?: Date) {
  const result = await db.review.deleteMany({where: {id: recordId.parse(reviewId), customer: actor(userId), updatedAt: seen}});
  return result.count === 1;
}

export async function getOwnProductReview(db: ReviewDatabase, userId: string, productId: string) {
  const row = await db.review.findFirst({where: {customer: actor(userId), productId: recordId.parse(productId)}, select: ownFields});
  return row && withRating(row);
}

function pageWindow(requested: number, count: number, size: number) {
  const pages = Math.max(1, Math.ceil(count / size));
  const page = Number.isSafeInteger(requested) ? Math.max(1, Math.min(requested, pages)) : 1;
  return {page, pages, skip: (page - 1) * size};
}

export async function getReviewHistory(db: Pick<PrismaClient, '$transaction'>, userId: string, locale: StoreLocale, requested: number, perPage = 10) {
  const where = {customer: actor(userId)};
  return db.$transaction(async tx => {
    const size = cabinetPageSize(perPage, 10);
    const {page, pages, skip} = pageWindow(requested, await tx.review.count({where}), size);
    const rows = await tx.review.findMany({where, select: ownFields, orderBy: newestFirst, skip, take: size});
    const items = rows.map(withRating);
    const products = items.length ? (await queryListing(tx, locale, parseCatalogQuery({perPage: String(size)}),
      {productIds: items.map(item => item.productId)})).products : [];
    const cards = new Map(products.map(p => {
      const {first, range} = cardOffer(p);
      // Reviews belong to the model. Identify the same variant as the current offer, even without FX.
      const variant = first ?? p.variants.find(v => v.available) ?? p.variants[0];
      return [p.id, {
        name: p.name, slug: p.slug, image: p.images[0]?.url ?? null,
        sku: variant.sku, variantLabel: variant.label,
        price: first?.price ?? null, regular: first?.regular ?? null, fromPrice: range
      }];
    }));
    return {page, pages, items: items.map(item => ({...item, product: cards.get(item.productId) ?? null}))};
  }, {isolationLevel: 'RepeatableRead'});
}

export function getProductReviewPage(db: Pick<PrismaClient, '$transaction'>, productId: string, locale: StoreLocale, requested: number) {
  const limit = 5;
  const where = {productId: recordId.parse(productId), status: 'PUBLISHED', product: publishedProduct(locale)} satisfies Prisma.ReviewWhereInput;
  return db.$transaction(async tx => {
    const summary = await tx.review.aggregate({where, _count: {_all: true}, _avg: {ratingHalfSteps: true}});
    const count = summary._count._all;
    const {page, pages, skip} = pageWindow(requested, count, limit);
    const rows = await tx.review.findMany({where, orderBy: newestFirst, skip, take: limit, select: publicFields});
    return {page, pages, items: rows.map(withRating), count,
      average: summary._avg.ratingHalfSteps === null ? null : summary._avg.ratingHalfSteps / 2};
  }, {isolationLevel: 'RepeatableRead'});
}
