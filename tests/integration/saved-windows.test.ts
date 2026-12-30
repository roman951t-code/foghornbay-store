import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import type {StoreSession} from '@/lib/auth';
import {guestWindow, savedBatchSize} from '@/lib/wishlist-pages';
import {basket, buyer, db, setupCommerce, teardownCommerce} from './commerce-fixture';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({revalidatePath: vi.fn()}));
vi.mock('@/server/db', () => ({getDatabase: () => db}));
vi.mock('@/server/auth/store-session', () => ({readStoreAuth: async () => ({session})}));
const {loadWishlist, readSavedIds, readSavedLinks, readGuestRanks, readSavedPage, setSavedProduct} = await import('@/app/actions/wishlist');
const {submitProductReview, changeProductReview} = await import('@/app/actions/product-review');
const {checkLimit, perMinute} = await import('@/server/limits/store');

let session: StoreSession = {status: 'guest'};
function login(id: string) {
  session = {status: 'authenticated', user: {id, name: 'Buyer'}, expiresAt: '2100-01-01T00:00:00Z'};
}
beforeAll(setupCommerce, 30000);
afterAll(teardownCommerce);

describe('saved collection windows', () => {
  it('merges over 200 products, keeps global offer order, handles missing cards and reads only owner links', async () => {
    session = {status: 'guest'};
    const {userId} = await buyer();
    const category = await db.category.findFirstOrThrow();
    const products = Array.from({length: savedBatchSize + 3}, (_, index) => ({
      id: randomUUID(), slug: 'saved-' + String(index).padStart(3, '0'), defaultVariantId: randomUUID(),
      status: 'PUBLISHED' as const, primaryCategoryId: category.id, createdAt: new Date(1700000000000 + index * 1000)
    }));
    await db.$transaction(async tx => {
      await tx.product.createMany({data: products});
      await tx.productTranslation.createMany({data: products.map(p => ({
        productId: p.id, locale: 'en', name: p.slug, description: 'Fixture'
      }))});
      await tx.productVariant.createMany({data: products.map((p, i) => ({
        productId: p.id, id: p.defaultVariantId, sku: p.slug, stock: 1, priceUsdCents: 900 - i
      }))});
    });
    const ids = products.map(p => p.id);
    const first = ids.slice(0, savedBatchSize);
    const tail = ids.slice(savedBatchSize);
    const missing = randomUUID();
    await expect(readGuestRanks('en', ids)).rejects.toThrow(RangeError);
    await expect(readSavedPage('en', ids, null, 1, 8, 'newest')).rejects.toThrow(RangeError);
    const duplicate = await readSavedPage('en', [ids[0].toUpperCase(), ids[0]], null, 1, 8, 'newest');
    expect(duplicate).toMatchObject({cards: [{id: ids[0]}], missing: []});
    const ranks = [...await readGuestRanks('en', first), ...await readGuestRanks('en', tail)];
    expect(ranks).toHaveLength(203);
    for (const sort of ['price-asc', 'price-desc', 'newest'] as const) {
      const result = guestWindow([...ids, missing], ranks, 1, 8, sort);
      expect(result.ids).toEqual((sort === 'price-desc' ? ids : ids.toReversed()).slice(0, 8));
      expect(result.slugs).toHaveLength(203);
    }
    expect(guestWindow([...ids, missing], ranks, 100, 8, 'newest')).toMatchObject({page: 26, pages: 26,
      ids: [ids[2], ids[1], ids[0], missing]});
    login(userId);
    await expect(loadWishlist(userId, ids)).rejects.toThrow(RangeError);
    expect(await readSavedIds(userId)).toHaveLength(0);
    expect(await loadWishlist(userId, first)).toHaveLength(savedBatchSize);
    expect(await loadWishlist(userId, tail)).toHaveLength(3);
    const batch = await readSavedIds(userId);
    expect(batch).toHaveLength(200);
    expect([...batch, ...await readSavedIds(userId, batch.at(-1))]).toEqual(ids.toSorted());
    const initial = await readSavedPage('en', [], userId, 1, 8, 'price-asc');
    expect(initial.cards.map(card => card.id)).toEqual(ids.toReversed().slice(0, 8));
    expect(initial.slugs).toHaveLength(200);
    expect(await readSavedLinks(userId, 'en', initial.slugs.at(-1)!)).toEqual(products.slice(200).map(p => p.slug));
    await db.product.update({where: {id: ids[0]}, data: {status: 'ARCHIVED'}});
    const last = await readSavedPage('en', [], userId, 999, 8, 'price-asc');
    expect(last.cards.map(card => card.id)).toEqual([ids[2], ids[1]]);
    expect(last.missing).toEqual([ids[0]]);
    expect(await setSavedProduct(userId, ids[0], 'en', false)).toEqual([]);
    login((await buyer()).userId);
    await expect(readSavedIds(userId, batch.at(-1))).rejects.toThrow('session changed');
    await expect(readSavedLinks(userId, 'en', 'saved-199')).rejects.toThrow('session changed');
  });

  it('refuses a throttled edit before writing and leaves another reviewer unaffected', async () => {
    const {userId, productId} = await basket();
    await db.productTranslation.create({data: {productId, locale: 'en', name: 'Radio', description: 'Fixture'}});
    const input = {rating: 4, locale: 'en' as const, comment: 'First review'};
    login(userId);
    expect(await submitProductReview(userId, productId, input)).toBe('reviewPosted');
    const review = await db.review.findFirstOrThrow({where: {productId}});
    expect(await changeProductReview(userId, review.id, review.updatedAt.toISOString(), {comment: 'Edited review'})).toBe('reviewEdited');
    const current = await db.review.findUniqueOrThrow({where: {id: review.id}});
    for (let i = 2; i < perMinute.review; i++) expect(await checkLimit('review', userId)).toBeNull();
    expect(await changeProductReview(userId, review.id, current.updatedAt.toISOString(), null)).toBe('reviewFailed');
    expect(await db.review.findUnique({where: {id: review.id}})).toEqual(current);
    const other = await buyer();
    login(other.userId);
    expect(await submitProductReview(other.userId, productId, input)).toBe('reviewPosted');
  });
});
