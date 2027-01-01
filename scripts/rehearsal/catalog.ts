import assert from 'node:assert/strict';
import {exampleAuthor} from '../../prisma/seed/catalog';
import {seedDemoCatalog} from '../../prisma/seed/demo';
import {loadHostedCatalog, seedHostedCatalog} from '../../prisma/seed/hosted';
import {locales} from '../../prisma/seed/fixtures';
import type {PrismaClient} from '../../src/generated/prisma/client';
import {informationPages} from '../../src/lib/information-pages';
import {readExchangeRate, setManualRate} from '../../src/server/pricing/exchange-rates';

function inventory(db: PrismaClient) {
  return db.productVariant.findMany({
    orderBy: {id: 'asc'}, select: {id: true, sku: true, stock: true, priceUsdCents: true}
  });
}

async function customerCounts(db: PrismaClient) {
  return {
    users: await db.user.count(), accounts: await db.account.count(), sessions: await db.session.count(),
    verifications: await db.verification.count(), customers: await db.customer.count(), orders: await db.order.count()
  };
}

// The caller isolates the database and serializes setup. Never reset a later operator rate on replay.
export async function provisionCatalog(db: PrismaClient, initial: boolean, profile: 'demo' | 'hosted') {
  const customers = await customerCounts(db);
  if (initial) assert.ok(Object.values(customers).every(count => count === 0), 'Expected an empty customer baseline');
  const before = initial ? null : await inventory(db);
  const rate = await readExchangeRate(db);
  const expectedRate = rate ?? await setManualRate(db, '40.00');
  const fixture = profile === 'demo' ? await seedDemoCatalog(db) :
    await seedHostedCatalog(db, 'fixture', (await loadHostedCatalog()).digest);
  if (!rate) assert.equal(expectedRate.usdToUah, '40.00000000');
  assert.deepEqual(await readExchangeRate(db), expectedRate);
  assert.deepEqual(await customerCounts(db), initial ?
    {...customers, users: 1, customers: 1} : customers);
  const author = await db.user.findUniqueOrThrow({where: {id: exampleAuthor}, select: {
    _count: {select: {sessions: true, accounts: true}}, customer: {select: {_count: {select: {reviews: true}}}}
  }});
  assert.deepEqual(author._count, {sessions: 0, accounts: 0});
  assert.equal(author.customer?._count.reviews, profile === 'demo' ? 14 : 28);

  const variants = await inventory(db);
  if (before) assert.deepEqual(variants, before, 'Provisioning changed an existing SKU, price or stock level');
  const counts = {
    products: await db.product.count(), variants: variants.length, photos: await db.productMedia.count(),
    categories: await db.category.count(), pages: await db.contentPage.count(),
    collections: await db.collection.count(), promotions: await db.promotion.count()
  };
  assert.deepEqual(counts, {
    ...(profile === 'demo' ? {products: 42, variants: 72, photos: 45} : {products: 84, variants: 133, photos: 175}),
    categories: fixture.categories,
    pages: Object.keys(informationPages).length, collections: 5, promotions: 5
  });

  // Check the stored publication data independent of the day the rehearsal runs.
  const publishedAt = {lte: new Date('2026-12-14T00:00:00Z')};
  for (const locale of locales) {
    assert.equal(await db.product.count({where: {
      status: 'PUBLISHED', defaultVariantId: {not: null}, media: {some: {}},
      translations: {some: {locale, name: {not: ''}, description: {not: ''}}}
    }}), counts.products);
    assert.equal(await db.categoryTranslation.count({where: {locale, name: {not: ''}}}), counts.categories);
    assert.equal(await db.productMediaTranslation.count({where: {locale, alt: {not: ''}}}), counts.photos);
    const pages = await db.contentPageTranslation.findMany({
      where: {locale, publishedAt, pageSlug: {in: Object.keys(informationPages)}, title: {not: ''}},
      select: {sections: true}
    });
    assert.equal(pages.length, counts.pages);
    assert.ok(pages.every(page => Array.isArray(page.sections) && page.sections.length > 0));
    assert.equal(await db.collectionTranslation.count({where: {
      locale, publishedAt, title: {not: ''}, collection: {products: {some: {}}}
    }}), counts.collections);
    assert.equal(await db.promotionTranslation.count({where: {
      locale, publishedAt, title: {not: ''}, actionLabel: {not: ''}, promotion: {collectionSlug: {not: null}}
    }}), counts.promotions);
  }
  return {...counts, fxVersion: expectedRate.version};
}
