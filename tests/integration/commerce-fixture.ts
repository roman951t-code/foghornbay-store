import {createHash, randomUUID} from 'node:crypto';
import type {CheckoutQuote, Prisma} from '@/generated/prisma/client';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {temporaryDatabase} from './temporary-database';

const storage = temporaryDatabase(assertLocalDatabase(process.env.DATABASE_URL, 'test'));
export const db = storage.db;
export const teardownCommerce = storage.close;
let categoryId: string;
let fxVersion: number;

export async function setupCommerce() {
  await storage.migrate();
  categoryId = (await db.category.create({data: {slugUk: 'audio', slugEn: 'audio'}})).id;
  fxVersion = (await db.exchangeRate.create({data: {usdToUah: '40.12500000'}})).version;
}

export async function buyer() {
  const id = randomUUID();
  const email = id + '@example.test';
  const customer = await db.customer.create({data: {
    user: {create: {id, name: 'Demo Buyer', email}},
    cart: {create: {}}
  }});
  return {userId: id, customerId: customer.id, email};
}

export async function basket() {
  const actor = await buyer();
  const id = randomUUID();
  const product = await db.product.create({
    data: {
      slug: 'radio-' + id, primaryCategoryId: categoryId,
      variants: {create: {sku: 'radio-' + id, stock: 8, priceUsdCents: 200, options: {color: 'blue'}}}
    },
    include: {variants: true}
  });
  const variant = product.variants[0];
  await db.product.update({where: {id: product.id}, data: {status: 'PUBLISHED', defaultVariantId: variant.id}});
  const line = await db.cartLine.create({data: {customerId: actor.customerId, variantId: variant.id, quantity: 2}});
  const address = await db.customerAddress.create({data: {
    customerId: actor.customerId, countryCode: 'UA', city: 'Demo City', addressLine1: '1 Sample Street'
  }});
  return {...actor, productId: product.id, variant, line, address};
}

export type Basket = Awaited<ReturnType<typeof basket>>;

export function itemData(source: Basket, quoteId: string) {
  return {
    quoteId, variantId: source.variant.id, productId: source.productId, cartLineId: source.line.id,
    cartLineVersion: source.line.version, quantity: source.line.quantity, sku: source.variant.sku,
    productName: 'FM-20', options: {color: 'blue'}, baseUnitUsdCents: 200, unitPriceMinor: 8025n, discountMinor: 50n
  };
}

type QuoteChanges = Partial<Pick<Prisma.CheckoutQuoteUncheckedCreateInput,
  'issuedAt' | 'expiresAt' | 'locale' | 'currency' | 'fxVersion' | 'consumedAt' |
  'shippingMinor' | 'couponCode' | 'couponDiscountMinor'>>;

export async function databaseTime() {
  const [clock] = await db.$queryRaw<{now: Date}[]>`SELECT clock_timestamp() AS now`;
  return clock.now;
}

export async function createFixtureQuote(data: Prisma.CheckoutQuoteUncheckedCreateInput) {
  // Prisma binds an omitted issuedAt from Node. Match the receipt trigger's database clock.
  const issuedAt = data.issuedAt ?? await databaseTime();
  return db.checkoutQuote.create({data: {...data, issuedAt}});
}

export async function openQuote(source: Basket, changes: QuoteChanges = {}) {
  const cart = await db.cart.findUniqueOrThrow({where: {customerId: source.customerId}});
  const {countryCode, city, addressLine1} = source.address;
  return createFixtureQuote({
    customerId: source.customerId, cartVersion: cart.version, locale: 'uk', currency: 'UAH', fxVersion,
    shippingMinor: 75n, couponDiscountMinor: 100n, couponCode: 'DEMO',
    shippingMethod: 'demo-delivery', shippingAddress: {countryCode, city, addressLine1}, ...changes
  });
}

export async function pricedQuote(source: Basket, changes: QuoteChanges = {}) {
  const quote = await openQuote(source, changes);
  await db.checkoutItem.create({data: itemData(source, quote.id)});
  return db.checkoutQuote.findUniqueOrThrow({where: {id: quote.id}});
}

export const payloadHash = createHash('sha256').update('synthetic checkout request').digest('hex');

export function receiptData(source: Basket, quote: Pick<CheckoutQuote, 'id' | 'revision'>, idempotencyKey: string = randomUUID()) {
  return {
    quoteId: quote.id, customerId: source.customerId, quoteRevision: quote.revision, idempotencyKey, payloadHash,
    recipientName: 'Demo Buyer', contactEmail: source.email,
    subtotalMinor: 16050n, discountMinor: 150n, totalMinor: 15975n
  };
}
