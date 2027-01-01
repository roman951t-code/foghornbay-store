import 'server-only';
import {createHash} from 'node:crypto';
import type {Prisma, PrismaClient, StoreLocale} from '@/generated/prisma/client';
import {cartEdit, cartTransfer, cartVersion, editedQuantity, editFeedback, maxCartQuantity,
  type CartEdit, type CartFeedback, type CartLine, type CartSnapshot, type CartTransfer, type TransferResult} from '@/lib/cart';
import {convertedMinor, currencyForLocale, fitsMinorUnits, money, parseUsdToUah} from '@/lib/pricing/money';
import {publishedProduct} from '@/server/catalog/published-product';
import {readExchangeRate} from '@/server/pricing/exchange-rates';
import {quantityRules} from '@/server/pricing/quantity-offer';
import {quantityOfferMinimum} from '@/lib/pricing/basket';

type Database = Pick<PrismaClient, '$transaction'>;
type Tx = Prisma.TransactionClient;

export async function readCartOffers(tx: Tx, locale: StoreLocale, ids: string[], expectedSkus?: ReadonlyMap<string, string>) {
  const currency = currencyForLocale(locale);
  const variants = await tx.productVariant.findMany({
    where: {id: {in: ids}, product: publishedProduct(locale)},
    select: {id: true, sku: true, stock: true, priceUsdCents: true, product: {select: {slug: true}},
      markdown: {select: {basisPoints: true}}}
  });
  const fx = currency === 'UAH' ? await readExchangeRate(tx) : null;
  const rate = fx && parseUsdToUah(fx.usdToUah);
  const participates=await quantityRules(tx,variants.map(v=>v.id));
  const matching = expectedSkus ? variants.filter(variant => expectedSkus.get(variant.id) === variant.sku) : variants;
  return new Map(matching.map(variant => {
    const base = money('USD', BigInt(variant.priceUsdCents));
    const minor = currency === 'USD' || rate ? convertedMinor(base, currency, rate) : null;
    return [variant.id, {stock: variant.stock, markdownBps: variant.markdown?.basisPoints ?? 0,
      quantityOffer: variant.stock >= quantityOfferMinimum && !variant.markdown?.basisPoints && participates(variant.id,variant.product.slug),
      unitPrice: minor !== null && fitsMinorUnits(minor) ? money(currency, minor) : null}];
  }));
}

export function getAccountCart(db: Database, userId: string): Promise<CartSnapshot> {
  // The line query and its revision must describe the same committed cart.
  return db.$transaction(async tx => {
    const cart = await tx.cart.findFirst({where: {customer: {userId}}, select: {
      version: true, lines: {orderBy: {variantId: 'asc'}, select: {variantId: true, quantity: true}}
    }});
    return {version: String(cart?.version ?? 0), lines: cart?.lines ?? []};
  }, {isolationLevel: 'RepeatableRead'});
}

export async function lockCart(tx: Tx, userId: string, create: boolean) {
  if (create) {
    await tx.customer.createMany({data: {userId}, skipDuplicates: true});
    const customer = await tx.customer.findUniqueOrThrow({where: {userId}, select: {id: true}});
    await tx.cart.createMany({data: {customerId: customer.id}, skipDuplicates: true});
  }
  const [cart] = await tx.$queryRaw<{customerId: string; version: bigint}[]>`
    SELECT c."customerId", c.version FROM "Cart" c JOIN "Customer" owner ON owner.id = c."customerId"
    WHERE owner."userId" = ${userId} FOR UPDATE OF c`;
  return cart;
}

export function putLine(tx: Tx, customerId: string, variantId: string, quantity: number) {
  return tx.cartLine.upsert({where: {customerId_variantId: {customerId, variantId}},
    create: {customerId, variantId, quantity}, update: {quantity}});
}

export function changeCartLine(db: Database, userId: string | null, locale: StoreLocale, input: CartEdit):
Promise<CartFeedback | 'guest'> {
  const {variantId, quantity, version} = cartEdit.parse(input);
  return db.$transaction(async tx => {
    if (quantity !== 0) {
      const offer = (await readCartOffers(tx, locale, [variantId])).get(variantId);
      if (!offer?.unitPrice) return 'unavailable';
      if (offer.stock < (quantity === 'add' ? 1 : quantity)) return 'outOfStock';
    }
    if (userId === null) return 'guest';

    const cart = await lockCart(tx, userId, quantity !== 0);
    if (String(cart?.version ?? 0) !== version) return 'cartChanged';
    if (!cart) return 'removed';
    const {customerId} = cart;
    const where = {customerId_variantId: {customerId, variantId}};
    const current = (await tx.cartLine.findUnique({where, select: {quantity: true}}))?.quantity ?? 0;
    const next = editedQuantity(current, quantity);
    if (next !== current) {
      if (next === 0) await tx.cartLine.delete({where});
      else await putLine(tx, customerId, variantId, next);
    }
    return editFeedback(current, next);
  }, {isolationLevel: 'ReadCommitted'});
}

export function transferGuestCart(db: Database, userId: string, input: CartTransfer, expectedVersion: string): Promise<TransferResult> {
  const {id, locale, lines} = cartTransfer.parse(input);
  cartVersion.parse(expectedVersion);
  lines.sort((a, b) => a.variantId.localeCompare(b.variantId));
  const payloadHash = createHash('sha256').update(JSON.stringify([locale, lines])).digest('hex');

  return db.$transaction(async tx => {
    const cart = await lockCart(tx, userId, true);
    const {customerId} = cart;
    const receipt = await tx.cartTransfer.findUnique({where: {id}});
    if (receipt) {
      if (receipt.customerId !== customerId || receipt.payloadHash !== payloadHash) return {status: 'idempotencyConflict'};
      // Return the original acknowledgement even after another tab removes a line or stock changes.
      return {status: 'merged', applied: receipt.applied as CartLine[]};
    }
    if (String(cart.version) !== expectedVersion) return {status: 'cartChanged'};

    const ids = lines.map(line => line.variantId);
    const offers = await readCartOffers(tx, locale, ids);
    const existing = await tx.cartLine.findMany({where: {customerId, variantId: {in: ids}},
      select: {variantId: true, quantity: true}});
    const quantities = new Map(existing.map(line => [line.variantId, line.quantity]));
    const applied = lines.map(({variantId, quantity}) => {
      const offer = offers.get(variantId);
      const limit = offer?.unitPrice ? Math.min(maxCartQuantity, offer.stock) : 0;
      const room = Math.max(0, limit - (quantities.get(variantId) ?? 0));
      return {variantId, quantity: Math.min(room, quantity)};
    });

    // The unique ID also prevents two different accounts from claiming the same batch.
    const receiptWrite = await tx.cartTransfer.createMany({data: {id, customerId, payloadHash, applied}, skipDuplicates: true});
    if (!receiptWrite.count) return {status: 'idempotencyConflict'};
    for (const {variantId, quantity} of applied) {
      if (quantity) await putLine(tx, customerId, variantId, (quantities.get(variantId) ?? 0) + quantity);
    }
    return {status: 'merged', applied};
  }, {isolationLevel: 'ReadCommitted'});
}

export function clearAccountCart(db: Database, userId: string, version: string) {
  cartVersion.parse(version);
  return db.$transaction(async tx => {
    const cart = await lockCart(tx, userId, false);
    if (String(cart?.version ?? 0) !== version) return 'cartChanged' as const;
    if (cart) await tx.cartLine.deleteMany({where: {customerId: cart.customerId}});
    return 'removed' as const;
  });
}
