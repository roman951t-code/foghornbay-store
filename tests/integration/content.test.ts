import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {parseCatalogQuery} from '@/lib/catalog-query';
import type {StoreLocale} from '@/generated/prisma/client';
import uk from '../fixtures/content.uk.json';
import catalogUk from '../fixtures/catalog.uk.json';
import {basket, buyer, db, setupCommerce, teardownCommerce} from './commerce-fixture';

vi.mock('server-only', () => ({}));
const {queryListing} = await import('@/server/catalog/listing');
const {getPublicHomeFeatures, getPublicPage, listPublicCollections, listPublicPromotions} = await import('@/server/content/public-content');
const {createOwnReview, deleteOwnReview, updateOwnReview, getProductReviewPage, getOwnProductReview, getReviewHistory} = await import('@/server/reviews/reviews');

beforeAll(setupCommerce, 30000);
afterAll(teardownCommerce);

const start = new Date('2026-11-01T00:00:00Z');
const end = new Date('2026-12-01T00:00:00Z');
const before = new Date(start.getTime() - 1);
const section = {anchor: 'returns', heading: 'Returns', body: 'Items can be returned within 14 days.'};
const translatedSection = {anchor: 'returns', heading: uk.heading, body: uk.body};
const englishReview = {locale: 'en' as const, rating: 4.5, comment: 'Clear sound and simple controls.'};

async function catalogProduct(locales: StoreLocale[] = ['uk', 'en']) {
  const item = await basket();
  await db.productTranslation.createMany({data: locales.map(locale => ({
    productId: item.productId, locale,
    name: locale === 'uk' ? catalogUk.product : 'Portable radio',
    description: locale === 'uk' ? catalogUk.description : 'A compact radio.'
  }))});
  const {slug} = await db.product.findUniqueOrThrow({where: {id: item.productId}, select: {slug: true}});
  return {...item, slug};
}

function collectionCopy(locale: StoreLocale, publishedAt: Date | null = start) {
  return {locale, title: locale === 'uk' ? uk.collection : 'Editorial picks',
    description: locale === 'uk' ? uk.description : 'Selected audio products.', publishedAt};
}

describe('localized information pages', () => {
  it('publishes each locale separately and resolves related links against the same locale and clock', async () => {
    await db.contentPage.create({data: {slug: 'faq', translations: {create: [
      {locale: 'en', title: 'FAQ', sections: [section], publishedAt: start},
      {locale: 'uk', title: uk.title, sections: [translatedSection], publishedAt: end}
    ]}}});
    await db.contentPage.create({data: {slug: 'return-refund', translations: {create: [
      {locale: 'en', title: 'Returns', sections: [section], publishedAt: start},
      {locale: 'uk', title: uk.heading, sections: [translatedSection], publishedAt: null}
    ]}}});
    await db.contentPage.create({data: {slug: 'shipping-terms'}});
    await db.contentPageLink.createMany({data: [
      {pageSlug: 'faq', relatedSlug: 'return-refund'}, {pageSlug: 'faq', relatedSlug: 'shipping-terms'}
    ]});
    expect(await getPublicPage(db, 'faq', 'en', before)).toBeNull();
    expect(await getPublicPage(db, 'faq', 'uk', start)).toBeNull();
    const page = await getPublicPage(db, 'faq', 'en', start);
    expect(page).toEqual({slug: 'faq', title: 'FAQ', sections: [section], updatedAt: expect.any(Date), hasAlternate: false,
      related: [{slug: 'return-refund', title: 'Returns'}]});
    expect(await getPublicPage(db, 'faq', 'uk', end)).toMatchObject({title: uk.title, sections: [translatedSection], related: []});
    await db.contentPageTranslation.update({where: {pageSlug_locale: {pageSlug: 'return-refund', locale: 'en'}},
      data: {publishedAt: null}});
    expect((await getPublicPage(db, 'faq', 'en', start))?.related).toEqual([]);
  });

  it('validates localized copy, unique section anchors, related pages and the last edit timestamp', async () => {
    await db.contentPage.create({data: {slug: 'about-us'}});
    const key = {pageSlug: 'about-us', locale: 'en' as const};
    const where = {pageSlug_locale: key};
    const draft = await db.contentPageTranslation.create({data: {...key, title: '', updatedAt: before}});
    await expect(db.contentPageTranslation.update({where, data: {publishedAt: start}})).rejects.toThrow(/public_copy/);
    for (const sections of [[section, section], [{...section, heading: ' '}], [{...section, anchor: 'bad link'}],
      [{...section, body: null}], [{anchor: 'a', heading: 'A'}], [{...section, extra: 'internal'}], [3], [null], {bad: true}]) {
      await expect(db.contentPageTranslation.update({where, data: {sections}})).rejects.toThrow(/sections/);
    }
    const changed = await db.contentPageTranslation.update({where, data: {title: 'About us', sections: [section], publishedAt: start}});
    expect(changed.updatedAt.getTime()).toBeGreaterThan(draft.updatedAt.getTime());
    await expect(db.contentPageTranslation.create({data: {...key, title: 'Duplicate'}})).rejects.toMatchObject({code: 'P2002'});
    await expect(db.contentPageLink.create({data: {pageSlug: 'about-us', relatedSlug: 'about-us'}})).rejects.toThrow(/distinct/);
    await expect(db.contentPage.create({data: {slug: '../bad'}})).rejects.toThrow(/ContentPage_slug/);
  });
});

describe('scheduled collections and promotions', () => {
  it('orders unique members across categories and includes only products published in the requested locale', async () => {
    const [both, englishOnly, archived] = await Promise.all([catalogProduct(), catalogProduct(['en']), catalogProduct()]);
    const category = await db.category.create({data: {slugEn: 'second-category', slugUk: 'second-category'}});
    await db.product.update({where: {id: englishOnly.productId}, data: {primaryCategoryId: category.id}});
    await db.product.update({where: {id: archived.productId}, data: {status: 'ARCHIVED'}});
    const slug = 'audio-picks';
    await db.collection.create({data: {slug, startsAt: start, endsAt: end,
      translations: {create: [collectionCopy('uk'), collectionCopy('en')]},
      products: {create: [archived, englishOnly, both].map((item, sortOrder) => ({productId: item.productId, sortOrder}))}
    }});
    await db.collection.create({data: {slug: 'second-list', products: {create: {productId: both.productId}}}});
    await expect(db.collectionProduct.create({data: {collectionSlug: slug, productId: both.productId}})).rejects.toMatchObject({code: 'P2002'});
    const rail = async (locale: StoreLocale) => (await getPublicHomeFeatures(db, locale, start)).rails.find(row => row.slug === slug);
    expect((await rail('en'))?.products.map(item => item.slug)).toEqual([englishOnly.slug, both.slug]);
    expect(await rail('uk')).toMatchObject({title: uk.collection, products: [{slug: both.slug}]});
    expect(await listPublicCollections(db, 'en', start)).toMatchObject([{slug}]);
    for (const at of [before, end]) expect(await listPublicCollections(db, 'en', at)).toEqual([]);
    expect(await listPublicCollections(db, 'uk', end)).toEqual([]);
    await db.collectionTranslation.update({where: {collectionSlug_locale: {collectionSlug: slug, locale: 'uk'}}, data: {publishedAt: null}});
    expect(await rail('uk')).toBeUndefined();
    expect(await listPublicCollections(db, 'uk', start)).toEqual([]);
  });

  it('hides a sold-out collection on home until stock returns and keeps its full listing available', async () => {
    const item = await catalogProduct();
    const slug = 'limited-selection';
    await db.collection.create({data: {slug, translations: {create: collectionCopy('en')},
      products: {create: {productId: item.productId}}}});
    const rail = async () => (await getPublicHomeFeatures(db, 'en', start)).rails.find(row => row.slug === slug);
    try {
      expect(await rail()).toMatchObject({products: [{slug: item.slug, inStock: true}]});
      await db.productVariant.update({where: {id: item.variant.id}, data: {stock: 0}});
      expect(await rail()).toBeUndefined();
      const listing = await db.$transaction(tx => queryListing(tx, 'en', parseCatalogQuery({collection: slug}), {at: start}));
      expect(listing.products).toMatchObject([{slug: item.slug, inStock: false}]);
      await db.productVariant.update({where: {id: item.variant.id}, data: {stock: 1}});
      expect(await rail()).toMatchObject({products: [{slug: item.slug, inStock: true}]});
    } finally {
      await db.collection.delete({where: {slug}});
    }
  });

  it('keeps one action, falls back to the locale catalog and honors translation and schedule boundaries', async () => {
    const product = await catalogProduct(['en']);
    const slug = 'promo-target';
    await db.collection.create({data: {slug, translations: {create: [collectionCopy('uk'), collectionCopy('en')]},
      products: {create: {productId: product.productId}}}});
    const promo = 'audio-event';
    await db.promotion.create({data: {slug: promo, collectionSlug: slug, startsAt: start, endsAt: end,
      translations: {create: [
        {locale: 'en', title: 'Audio event', description: 'See the selection.', actionLabel: 'Explore', publishedAt: start},
        {locale: 'uk', title: uk.promotion, description: uk.description, actionLabel: uk.action, publishedAt: start}
      ]}
    }});
    const visible = (locale: StoreLocale, at = start) => listPublicPromotions(db, locale, at);
    expect(await visible('en', before)).toEqual([]);
    expect(await visible('en', end)).toEqual([]);
    expect(await visible('en')).toMatchObject([{slug: promo, action: {label: 'Explore', collectionSlug: slug}}]);
    expect(await visible('uk')).toMatchObject([{action: {label: uk.action, collectionSlug: null}}]);
    expect((await getPublicHomeFeatures(db, 'en', start)).promotional.map(p => p.slug)).toEqual([product.slug]);
    expect((await getPublicHomeFeatures(db, 'uk', start)).promotional).toEqual([]);
    await db.collection.update({where: {slug}, data: {endsAt: start}});
    expect((await getPublicHomeFeatures(db, 'en', start)).promotional).toEqual([]);
    expect(await visible('en')).toMatchObject([{action: {collectionSlug: null}}]);
    await db.collection.delete({where: {slug}});
    expect(await visible('en')).toMatchObject([{action: {collectionSlug: null}}]);
    await db.promotionTranslation.update({where: {promotionSlug_locale: {promotionSlug: promo, locale: 'uk'}}, data: {publishedAt: end}});
    expect(await visible('uk')).toEqual([]);
  });

  it('rejects empty or reversed time windows and incomplete published copy', async () => {
    await expect(db.collection.create({data: {slug: 'bad-window', startsAt: start, endsAt: start}})).rejects.toThrow(/Collection_window/);
    await expect(db.promotion.create({data: {slug: 'bad-window', startsAt: end, endsAt: start}})).rejects.toThrow(/Promotion_window/);
    await expect(db.collection.create({data: {slug: 'bad-copy', translations: {create: {...collectionCopy('en'), title: ' '}}}}))
      .rejects.toThrow(/public_copy/);
    await expect(db.promotion.create({data: {slug: 'bad-copy', translations: {create: {
      locale: 'en', title: 'Test', description: 'Description', actionLabel: '', publishedAt: start
    }}}})).rejects.toThrow(/public_copy/);
  });
});

describe('review authorship and publication', () => {
  it('lets the author edit one review in place, delete it and leave a new one', async () => {
    const item = await catalogProduct();
    const other = await buyer();
    const {id} = await createOwnReview(db, item.userId, item.productId, englishReview);
    const revised = {...englishReview, rating: 3.5, comment: 'Updated after a week.', advantages: 'Battery life.'};
    expect(await updateOwnReview(db, other.userId, id, revised)).toBe(false);
    expect(await deleteOwnReview(db, other.userId, id)).toBe(false);
    expect((await getReviewHistory(db, other.userId, 'en', 1)).items).toEqual([]);
    expect(await updateOwnReview(db, item.userId, id, revised)).toBe(true);
    expect((await getReviewHistory(db, item.userId, 'en', 1)).items).toMatchObject([{id, rating: 3.5, comment: revised.comment, advantages: revised.advantages}]);
    expect(await updateOwnReview(db, item.userId, id, {rating: 4})).toBe(true);
    expect((await getReviewHistory(db, item.userId, 'en', 1)).items).toMatchObject([{id, rating: 4, comment: revised.comment, advantages: revised.advantages}]);
    await updateOwnReview(db, item.userId, id, {advantages: null});
    expect(await getProductReviewPage(db, item.productId, 'en', 1)).toMatchObject({items: [{advantages: null}], count: 1, average: 4});
    expect(await deleteOwnReview(db, item.userId, id)).toBe(true);
    expect(await deleteOwnReview(db, item.userId, id)).toBe(false);
    expect(await getProductReviewPage(db, item.productId, 'en', 1)).toEqual({page: 1, pages: 1, items: [], count: 0, average: null});
    const replacement = await createOwnReview(db, item.userId, item.productId, {...revised, locale: 'uk', comment: uk.review});
    expect(replacement.id).not.toBe(id);
    expect(await db.review.count({where: {productId: item.productId}})).toBe(1);
  });

  it('gives concurrent submissions one slot per customer and product across locales', async () => {
    const item = await catalogProduct();
    const outcomes = await Promise.allSettled([
      createOwnReview(db, item.userId, item.productId, englishReview),
      createOwnReview(db, item.userId, item.productId, {...englishReview, locale: 'uk', comment: uk.review})
    ]);
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.find(result => result.status === 'rejected')?.reason).toMatchObject({code: 'P2002'});
    const other = await buyer();
    await createOwnReview(db, other.userId, item.productId, englishReview);
    expect(await db.review.count({where: {productId: item.productId}})).toBe(2);
  });

  it('uses the same published set for both paginated items and the rating, keeping private fields out', async () => {
    const item = await catalogProduct();
    const [other, pending, hidden] = await Promise.all([buyer(), buyer(), buyer()]);
    const first = await createOwnReview(db, item.userId, item.productId, englishReview);
    const second = await createOwnReview(db, other.userId, item.productId, {...englishReview, locale: 'uk', rating: 2, comment: uk.review});
    const published = [first.id, second.id];
    for (const rating of [2, 4.5, 2, 4.5]) {
      const author = await buyer();
      published.push((await createOwnReview(db, author.userId, item.productId, {...englishReview, rating})).id);
    }
    await db.review.updateMany({where: {productId: item.productId}, data: {createdAt: start}});
    for (const [owner, status] of [[pending, 'PENDING'], [hidden, 'HIDDEN']] as const) {
      const {id} = await createOwnReview(db, owner.userId, item.productId, englishReview);
      await db.review.update({where: {id}, data: {status}});
      await updateOwnReview(db, owner.userId, id, {...englishReview, comment: 'My revised feedback.'});
      expect((await getReviewHistory(db, owner.userId, 'en', 1)).items).toMatchObject([{id, status}]);
      await expect(createOwnReview(db, owner.userId, item.productId, englishReview)).rejects.toMatchObject({code: 'P2002'});
    }
    const a = await getProductReviewPage(db, item.productId, 'en', 1);
    const b = await getProductReviewPage(db, item.productId, 'uk', 2);
    for (const page of [a, b]) expect(page).toMatchObject({count: 6, pages: 2, average: 3.25});
    expect(a.items).toHaveLength(5);
    expect(b.items).toHaveLength(1);
    expect([...a.items, ...b.items].map(row => row.id)).toEqual(published.sort().reverse());
    expect(await getProductReviewPage(db, item.productId, 'en', 3)).toEqual(b);
    expect(Object.keys(a.items[0]).sort()).toEqual(['id', 'locale', 'rating', 'comment', 'advantages', 'disadvantages', 'createdAt', 'updatedAt'].sort());
    await db.productTranslation.delete({where: {productId_locale: {productId: item.productId, locale: 'uk'}}});
    expect(await getProductReviewPage(db, item.productId, 'uk', 1)).toEqual({page: 1, pages: 1, items: [], count: 0, average: null});
    await db.product.update({where: {id: item.productId}, data: {status: 'ARCHIVED'}});
    expect(await getProductReviewPage(db, item.productId, 'en', 1)).toEqual({page: 1, pages: 1, items: [], count: 0, average: null});
    expect(await deleteOwnReview(db, item.userId, first.id)).toBe(true);
  });

  it('keeps publication and ownership outside an author edit and prevents a new login from inheriting a review', async () => {
    const item = await catalogProduct();
    const review = await createOwnReview(db, item.userId, item.productId, englishReview);
    await db.review.update({where: {id: review.id}, data: {status: 'HIDDEN'}});
    const changeStatus = {rating: 5, status: 'PUBLISHED'};
    await expect(updateOwnReview(db, item.userId, review.id, changeStatus)).rejects.toThrow();
    expect(await updateOwnReview(db, item.userId, review.id, {rating: 5})).toBe(true);
    expect(await getProductReviewPage(db, item.productId, 'en', 1)).toEqual({page: 1, pages: 1, items: [], count: 0, average: null});
    await db.user.delete({where: {id: item.userId}});
    const replacement = await buyer();
    await db.user.update({where: {id: replacement.userId}, data: {email: item.email}});
    expect((await getReviewHistory(db, replacement.userId, 'en', 1)).items).toEqual([]);
    expect(await updateOwnReview(db, replacement.userId, review.id, {rating: 1})).toBe(false);
    expect(await deleteOwnReview(db, replacement.userId, review.id)).toBe(false);
  });

  it('validates feedback and prevents moving a review to another actor or product', async () => {
    const item = await catalogProduct(['en']);
    const other = await catalogProduct();
    await expect(createOwnReview(db, '', item.productId, englishReview)).rejects.toThrow(/UNAUTHENTICATED/);
    await expect(createOwnReview(db, item.userId, item.productId, {...englishReview, rating: 3.25})).rejects.toThrow();
    await expect(createOwnReview(db, item.userId, item.productId, {...englishReview, comment: '    '})).rejects.toThrow();
    await expect(createOwnReview(db, item.userId, item.productId, {...englishReview, locale: 'uk'})).rejects.toMatchObject({code: 'P2025'});
    const {id} = await createOwnReview(db, item.userId, item.productId, englishReview);
    await expect(db.review.update({where: {id}, data: {customerId: other.customerId}})).rejects.toThrow(/author and product/);
    await expect(db.review.update({where: {id}, data: {productId: other.productId}})).rejects.toThrow(/author and product/);
    const draft = await db.review.create({data: {customerId: other.customerId, productId: item.productId, locale: 'en',
      ratingHalfSteps: 10, comment: 'Unpublished feedback.'}});
    expect(draft.status).toBe('PENDING');
    expect(await getProductReviewPage(db, item.productId, 'en', 1)).toMatchObject({count: 1});
    await expect(db.review.update({where: {id}, data: {ratingHalfSteps: 11}})).rejects.toThrow(/Review_rating/);
    await expect(db.review.update({where: {id}, data: {comment: ' Hi '}})).rejects.toThrow(/Review_comment/);
    await expect(updateOwnReview(db, item.userId, id, {})).rejects.toThrow();
    await expect(deleteOwnReview(db, item.userId, '')).rejects.toThrow();
    expect(await db.review.count({where: {id}})).toBe(1);
  });
});

describe('private account content', () => {
  it('deduplicates views and newsletter choices by login and clears only the departing account', async () => {
    const item = await catalogProduct();
    const other = await buyer();
    for (const userId of [item.userId, other.userId]) {
      const key = {userId, productId: item.productId};
      await db.recentlyViewedProduct.upsert({where: {userId_productId: key}, create: {...key, viewedAt: start}, update: {}});
      await db.recentlyViewedProduct.upsert({where: {userId_productId: key}, create: key, update: {viewedAt: end}});
      await db.newsletterPreference.upsert({where: {userId}, create: {userId, subscribed: true}, update: {subscribed: true}});
      await db.newsletterPreference.upsert({where: {userId}, create: {userId, subscribed: true}, update: {subscribed: true}});
    }
    await db.newsletterPreference.update({where: {userId: item.userId}, data: {subscribed: false}});
    const own = (id: string) => db.user.findUnique({where: {id}, select: {
      newsletter: {select: {subscribed: true}}, recentlyViewed: {select: {productId: true, viewedAt: true}}
    }});
    expect(await own(item.userId)).toEqual({newsletter: {subscribed: false}, recentlyViewed: [{productId: item.productId, viewedAt: end}]});
    await db.user.delete({where: {id: item.userId}});
    expect(await db.recentlyViewedProduct.count({where: {userId: item.userId}})).toBe(0);
    expect(await db.newsletterPreference.count({where: {userId: item.userId}})).toBe(0);
    expect(await own(other.userId)).toEqual({newsletter: {subscribed: true}, recentlyViewed: [{productId: item.productId, viewedAt: end}]});
    const replacement = await db.user.create({data: {id: randomUUID(), name: 'New login', email: item.email}});
    expect(await own(replacement.id)).toEqual({newsletter: null, recentlyViewed: []});
  });
});

describe('storefront review pages', () => {
  it('clamps product pages to the published set while locating the author on any page', async () => {
    const item = await catalogProduct();
    const first = await createOwnReview(db, item.userId, item.productId, englishReview);
    for (let i = 0; i < 5; i++) {
      const other = await buyer();
      await createOwnReview(db, other.userId, item.productId, {...englishReview, rating: 2});
    }
    const last = await getProductReviewPage(db, item.productId, 'uk', 100000);
    expect(last).toMatchObject({page: 2, pages: 2, count: 6, average: (10 + englishReview.rating) / 6});
    expect(last.items.map(row => row.id)).toEqual([first.id]);
    expect(await getOwnProductReview(db, item.userId, item.productId)).toMatchObject({id: first.id});
    await db.review.update({where: first, data: {status: 'HIDDEN'}});
    expect(await getProductReviewPage(db, item.productId, 'en', 2)).toMatchObject({page: 1, pages: 1, count: 5, average: 2});
    expect(await getOwnProductReview(db, item.userId, item.productId)).toMatchObject({id: first.id, status: 'HIDDEN'});
  });

  it('pairs the current review price and SKU, including a sold-out model', async () => {
    const item = await catalogProduct();
    const other = await db.productVariant.create({data: {
      productId: item.productId, sku: 'alternate-' + item.productId, options: {}, stock: 0, priceUsdCents: 100
    }});
    await createOwnReview(db, item.userId, item.productId, englishReview);
    const shown = async () => (await getReviewHistory(db, item.userId, 'en', 1)).items[0].product;
    expect(await shown()).toMatchObject({sku: item.variant.sku, price: {minor: '200'}});
    await db.productVariant.update({where: {id: item.variant.id}, data: {stock: 0}});
    expect(await shown()).toMatchObject({sku: other.sku, variantLabel: null, price: {minor: '100'}});
  });

  it('keeps history and hidden text with the author when a product leaves the localized catalog', async () => {
    const item = await catalogProduct(['en']);
    const foreign = await buyer();
    const {id} = await createOwnReview(db, item.userId, item.productId, englishReview);
    await db.review.update({where: {id}, data: {status: 'PENDING'}});
    expect(await getReviewHistory(db, item.userId, 'en', 2)).toMatchObject({page: 1, items: [{id, status: 'PENDING', product: {slug: item.slug}}]});
    expect(await getReviewHistory(db, item.userId, 'uk', 1)).toMatchObject({items: [{id, product: null}]});
    expect((await getReviewHistory(db, foreign.userId, 'en', 1)).items).toEqual([]);
    expect(await getOwnProductReview(db, foreign.userId, item.productId)).toBeNull();
    await db.product.update({where: {id: item.productId}, data: {status: 'ARCHIVED'}});
    expect((await getReviewHistory(db, item.userId, 'en', 1)).items[0].product).toBeNull();
  });

  it('refuses a stale edit or delete after the author updates the original review', async () => {
    const item = await catalogProduct();
    const {id} = await createOwnReview(db, item.userId, item.productId, englishReview);
    const before = await db.review.update({where: {id}, data: {updatedAt: start}});
    expect(await updateOwnReview(db, item.userId, id, {rating: 4}, before.updatedAt)).toBe(true);
    expect(await updateOwnReview(db, item.userId, id, {rating: 1}, before.updatedAt)).toBe(false);
    expect(await deleteOwnReview(db, item.userId, id, before.updatedAt)).toBe(false);
    const fresh = await getOwnProductReview(db, item.userId, item.productId);
    expect(fresh?.rating).toBe(4);
    expect(await deleteOwnReview(db, item.userId, id, fresh!.updatedAt)).toBe(true);
  });

  it('paginates account history and moves back to the remaining page after deletion', async () => {
    const owner = await buyer();
    const ids: string[] = [];
    for (let i = 0; i < 11; i++) {
      const item = await catalogProduct(['en']);
      ids.push((await createOwnReview(db, owner.userId, item.productId, englishReview)).id);
    }
    await db.review.updateMany({where: {customerId: owner.customerId}, data: {createdAt: start}});
    const expected = ids.sort().reverse();
    const first = await getReviewHistory(db, owner.userId, 'en', 1);
    const last = await getReviewHistory(db, owner.userId, 'en', 99);
    expect(first.items.map(row => row.id)).toEqual(expected.slice(0, 10));
    expect(last).toMatchObject({page: 2, pages: 2, items: [{id: expected[10]}]});
    await deleteOwnReview(db, owner.userId, expected[10]);
    expect(await getReviewHistory(db, owner.userId, 'en', 2)).toMatchObject({page: 1, pages: 1});
  });
});
