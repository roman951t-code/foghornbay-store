import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {prismaAdapter} from 'better-auth/adapters/prisma';
import {
  basket, buyer, databaseTime, db, itemData, openQuote, payloadHash, pricedQuote, receiptData, setupCommerce, teardownCommerce
} from './commerce-fixture';

vi.mock('server-only', () => ({}));
const {lookupCheckoutResult} = await import('@/server/checkout/lookup-checkout-result');

beforeAll(setupCommerce, 30000);
afterAll(teardownCommerce);

describe('accounts and ownership', () => {
  it('round-trips the four Better Auth core models using the installed Prisma adapter', async () => {
    const adapter = prismaAdapter(db, {provider: 'postgresql'})({});
    const email = randomUUID() + '@example.test';
    await adapter.create({model: 'user', data: {name: 'Test User', email, emailVerified: false}});
    const {id: userId} = await db.user.findUniqueOrThrow({where: {email}});
    const expiresAt = new Date(Date.now() + 60000);
    const identity = {userId, providerId: 'test-provider', accountId: randomUUID()};
    await adapter.create({model: 'account', data: identity});
    await adapter.create({model: 'session', data: {userId, token: randomUUID(), expiresAt}});
    await adapter.create({model: 'verification', data: {identifier: email, value: randomUUID(), expiresAt}});
    const user = await db.user.findUniqueOrThrow({where: {id: userId}, include: {sessions: true, accounts: true}});
    expect(user.emailVerified).toBe(false);
    expect(user.sessions).toHaveLength(1);
    expect(user.accounts[0].accountId).toBe(identity.accountId);
    expect(await db.verification.count({where: {identifier: email}})).toBe(1);
    const other = await buyer();
    await expect(db.account.create({data: {...identity, id: randomUUID(), userId: other.userId}}))
      .rejects.toMatchObject({code: 'P2002'});
    await db.user.delete({where: {id: userId}});
    expect(await db.session.count({where: {userId}})).toBe(0);
    expect(await db.account.count({where: {userId}})).toBe(0);
  });

  it('keeps address and wishlist ownership separate and wishlist membership unique per buyer', async () => {
    const one = await basket();
    const two = await buyer();
    const entry = {customerId: one.customerId, productId: one.productId};
    await db.wishlistItem.create({data: entry});
    await expect(db.wishlistItem.create({data: entry})).rejects.toMatchObject({code: 'P2002'});
    await db.wishlistItem.create({data: {...entry, customerId: two.customerId}});
    expect(await db.customerAddress.findFirst({where: {id: one.address.id, customer: {userId: two.userId}}})).toBeNull();
    await expect(db.customerAddress.update({where: {id: one.address.id}, data: {customerId: two.customerId}}))
      .rejects.toThrow(/immutable/);
    expect(await db.wishlistItem.count({where: {productId: one.productId}})).toBe(2);
  });
});

describe('versioned carts', () => {
  it('advances only for actual changes and distinguishes a deleted and re-added SKU', async () => {
    const source = await basket();
    const cart = () => db.cart.findUniqueOrThrow({where: {customerId: source.customerId}});
    const key = {customerId: source.customerId, variantId: source.variant.id};
    expect((await cart()).version).toBe(1n);
    await db.cartLine.update({where: {id: source.line.id}, data: {quantity: 2}});
    await db.cartLine.createMany({data: [{...key, quantity: 2}], skipDuplicates: true});
    expect((await cart()).version).toBe(1n);
    await Promise.all([1, 2].map(() => db.cartLine.update({
      where: {id: source.line.id}, data: {quantity: {increment: 1}}
    })));
    const line = await db.cartLine.findUniqueOrThrow({where: {id: source.line.id}});
    expect([line.quantity, line.version, (await cart()).version]).toEqual([4, 3n, 3n]);
    await db.cartLine.delete({where: {id: line.id}});
    const added = await db.cartLine.create({data: {...key, quantity: 1}});
    expect(added.id).not.toBe(line.id);
    expect(added.version).toBe(1n);
    expect((await cart()).version).toBe(5n);
    expect((await db.cartLine.deleteMany({where: {id: line.id, version: source.line.version}})).count).toBe(0);
    await expect(db.cartLine.update({where: {id: added.id}, data: {quantity: 0}})).rejects.toThrow(/CartLine_positive/);
    expect((await cart()).version).toBe(5n);
    await expect(db.cart.update({where: {customerId: source.customerId}, data: {version: 0}})).rejects.toThrow(/immutable/);
  });
});

describe('FX locks and quoted items', () => {
  it('keeps the rate and original 15-minute window through refresh, address and quantity edits', async () => {
    const source = await basket();
    const quote = await pricedQuote(source);
    expect(quote.expiresAt.getTime() - quote.issuedAt.getTime()).toBe(900000);
    const newer = await db.exchangeRate.create({data: {usdToUah: '41.12345678'}});
    const line = await db.cartLine.update({where: {id: source.line.id}, data: {quantity: 3}});
    const cart = await db.cart.findUniqueOrThrow({where: {customerId: source.customerId}});
    await db.$transaction([
      db.checkoutQuote.update({where: {id: quote.id}, data: {
        cartVersion: cart.version, shippingAddress: {countryCode: 'CA', city: 'Ottawa', addressLine1: '2 Sample Street'}
      }}),
      db.checkoutItem.update({where: {quoteId_variantId: {quoteId: quote.id, variantId: line.variantId}},
        data: {quantity: 3, cartLineVersion: line.version}})
    ]);
    const refreshed = await db.checkoutQuote.findUniqueOrThrow({where: {id: quote.id}, include: {fxRate: true}});
    expect(refreshed.fxRate.usdToUah.toFixed(8)).toBe('40.12500000');
    expect(refreshed.fxVersion).not.toBe(newer.version);
    expect(refreshed.expiresAt).toEqual(quote.expiresAt);
    expect(refreshed.cartVersion).toBe(cart.version);
    expect((await db.productVariant.findUniqueOrThrow({where: {id: line.variantId}})).stock).toBe(8);
    await expect(db.checkoutQuote.update({where: {id: quote.id}, data: {fxVersion: newer.version}}))
      .rejects.toThrow(/FX window/);
    await expect(db.checkoutQuote.update({where: {id: quote.id}, data: {locale: 'en', currency: 'USD'}}))
      .rejects.toThrow(/FX window/);
    await expect(db.checkoutQuote.update({where: {id: quote.id}, data: {expiresAt: new Date(quote.expiresAt.getTime() + 60000)}}))
      .rejects.toThrow(/428C9/);
    const english = await openQuote(source, {locale: 'en', currency: 'USD', fxVersion: newer.version});
    expect(english.id).not.toBe(quote.id);
    await expect(openQuote(source, {locale: 'uk', currency: 'USD'})).rejects.toThrow(/CheckoutQuote_currency/);
    await expect(openQuote(source, {issuedAt: quote.issuedAt, expiresAt: quote.issuedAt})).rejects.toThrow(/428C9/);
  });

  it('stores USD cents directly and rounds UAH per unit before extending the line', async () => {
    const source = await basket();
    const rate = await db.exchangeRate.create({data: {usdToUah: '40.12250000'}});
    const english = await openQuote(source, {locale: 'en', currency: 'USD', fxVersion: rate.version});
    await expect(db.checkoutItem.create({data: itemData(source, english.id)})).rejects.toThrow(/locked unit price/);
    const usd = await db.checkoutItem.create({data: {...itemData(source, english.id), unitPriceMinor: 200n}});
    expect(usd.unitPriceMinor).toBe(200n);
    const ukrainian = await openQuote(source, {fxVersion: rate.version});
    await expect(db.checkoutItem.create({data: {...itemData(source, ukrainian.id), unitPriceMinor: 8024n}}))
      .rejects.toThrow(/locked unit price/);
    const uah = await db.checkoutItem.create({data: itemData(source, ukrainian.id)});
    expect(uah.unitPriceMinor * BigInt(uah.quantity)).toBe(16050n);
  });

  it('requires confirmation of the refreshed revision when a base price or shipping address changes', async () => {
    const source = await basket();
    const quote = await pricedQuote(source);
    const where = {quoteId_variantId: {quoteId: quote.id, variantId: source.variant.id}};
    const initial = receiptData(source, quote);
    await db.checkoutItem.update({where, data: {unitPriceMinor: 8025n}});
    expect((await db.checkoutQuote.findUniqueOrThrow({where: {id: quote.id}})).revision).toBe(quote.revision);
    await db.productVariant.update({where: {id: source.variant.id}, data: {priceUsdCents: 201}});
    await expect(db.order.create({data: initial})).rejects.toThrow(/PRICE_CHANGED/);
    await db.checkoutItem.update({where, data: {baseUnitUsdCents: 201, unitPriceMinor: 8065n}});
    const repriced = await db.checkoutQuote.findUniqueOrThrow({where: {id: quote.id}});
    expect(repriced.revision).toBe(quote.revision + 1n);
    const updatedAmounts = {...initial, subtotalMinor: 16130n, totalMinor: 16055n};
    await expect(db.order.create({data: updatedAmounts})).rejects.toThrow(/changed since confirmation/);
    const confirmed = await db.checkoutQuote.update({where: {id: quote.id}, data: {
      shippingAddress: {countryCode: 'CA', city: 'Ottawa', addressLine1: '3 Example Street'}
    }});
    expect(confirmed.revision).toBe(repriced.revision + 1n);
    expect(confirmed.expiresAt).toEqual(quote.expiresAt);
    expect(confirmed.fxVersion).toBe(quote.fxVersion);
    await expect(db.order.create({data: {...updatedAmounts, quoteRevision: repriced.revision}}))
      .rejects.toThrow(/changed since confirmation/);
    const order = await db.order.create({data: {...updatedAmounts, quoteRevision: confirmed.revision}});
    expect(order.totalMinor).toBe(16055n);
  });

  it('rejects another buyer’s cart line or quote, invalid FX and direct consumption', async () => {
    const left = await basket();
    const right = await basket();
    const quote = await pricedQuote(left);
    await expect(db.checkoutItem.create({data: itemData(right, quote.id)})).rejects.toThrow(/owned cart line/);
    await expect(db.order.create({data: receiptData(right, quote)})).rejects.toMatchObject({code: 'P2003'});
    await expect(db.exchangeRate.create({data: {usdToUah: '0'}})).rejects.toThrow(/ExchangeRate_positive/);
    await expect(db.exchangeRate.update({where: {version: quote.fxVersion}, data: {usdToUah: '1'}})).rejects.toThrow(/immutable/);
    await expect(openQuote(right, {consumedAt: new Date()})).rejects.toThrow(/must be open/);
    await expect(db.checkoutQuote.update({where: {id: quote.id}, data: {consumedAt: new Date()}}))
      .rejects.toThrow(/Only its order/);
    await expect(db.checkoutQuote.update({where: {id: quote.id}, data: {shippingAddress: {city: 'Test City'}}}))
      .rejects.toThrow(/CheckoutQuote_address/);
    const unused = await pricedQuote(right);
    await db.checkoutQuote.delete({where: {id: unused.id}});
    expect(await db.checkoutItem.count({where: {quoteId: unused.id}})).toBe(0);
  });
});

describe('durable receipts and idempotency', () => {
  it('preserves amounts, source IDs, options, recipient, address and FX after live records change or disappear', async () => {
    const source = await basket();
    const quote = await pricedQuote(source);
    const order = await db.order.create({data: receiptData(source, quote)});
    const sameEmail = source.email;
    await db.customerAddress.update({where: {id: source.address.id}, data: {city: 'New City'}});
    await db.productVariant.update({where: {id: source.variant.id}, data: {sku: randomUUID(), priceUsdCents: 750}});
    await db.exchangeRate.create({data: {usdToUah: '42.01'}});
    await db.product.delete({where: {id: source.productId}});
    await db.customerAddress.delete({where: {id: source.address.id}});
    const receipt = await db.order.findUniqueOrThrow({
      where: {id: order.id}, include: {items: true, quote: {include: {fxRate: true}}, payment: true, events: true}
    });
    expect(receipt).toMatchObject({
      recipientName: 'Demo Buyer', contactEmail: sameEmail, subtotalMinor: 16050n, discountMinor: 150n, totalMinor: 15975n,
      quote: {currency: 'UAH', shippingMinor: 75n, shippingAddress: {city: 'Demo City', addressLine1: '1 Sample Street'},
        consumedAt: order.placedAt}, payment: {status: 'PENDING'}, events: [{kind: 'PLACED'}]
    });
    expect(receipt.items).toHaveLength(1);
    expect(receipt.items[0]).toMatchObject({
      variantId: source.variant.id, productId: source.productId, sku: source.variant.sku, productName: 'FM-20',
      options: {color: 'blue'}, quantity: 2, baseUnitUsdCents: 200, unitPriceMinor: 8025n, discountMinor: 50n
    });
    expect(receipt.quote.fxRate.usdToUah.toFixed(8)).toBe('40.12500000');

    const other = await basket();
    const otherQuote = await pricedQuote(other);
    const otherOrder = await db.order.create({data: receiptData(other, otherQuote)});
    await expect(db.customer.delete({where: {id: source.customerId}})).rejects.toThrow(/immutable/);
    await db.user.delete({where: {id: source.userId}});
    expect(await db.order.findUnique({where: {id: order.id}})).toBeNull();
    expect(await db.orderEvent.count({where: {orderId: order.id}})).toBe(0);
    expect(await db.orderPayment.count({where: {orderId: order.id}})).toBe(0);
    expect(await db.checkoutQuote.count({where: {id: quote.id}})).toBe(0);
    expect(await db.checkoutItem.count({where: {quoteId: quote.id}})).toBe(0);
    expect(await db.customer.count({where: {id: source.customerId}})).toBe(0);
    expect(await db.order.findUnique({where: {id: otherOrder.id}})).toMatchObject({customerId: other.customerId});
    const replacement = await db.user.create({data: {id: randomUUID(), email: sameEmail, name: 'Replacement'}});
    expect(await db.order.count({where: {customer: {userId: replacement.id}}})).toBe(0);
  });

  it('refuses placement on an open quote after the login is removed', async () => {
    const source = await basket();
    const quote = await pricedQuote(source);
    await db.user.delete({where: {id: source.userId}});
    await expect(db.order.create({data: receiptData(source, quote)})).rejects.toMatchObject({code: 'P2003'});
    expect(await db.checkoutQuote.count({where: {id: quote.id}})).toBe(0);
  });

  it('protects the receipt and allows separate order, payment and fulfillment updates', async () => {
    const source = await basket();
    const quote = await pricedQuote(source);
    const order = await db.order.create({data: receiptData(source, quote)});
    await db.order.update({where: {id: order.id}, data: {fulfillmentStatus: 'SHIPPED'}});
    await db.orderPayment.update({where: {orderId: order.id}, data: {status: 'VOIDED'}});
    await db.orderEvent.create({data: {orderId: order.id, kind: 'SHIPPED'}});
    const receipt = await db.order.findUniqueOrThrow({where: {id: order.id}, include: {payment: true}});
    expect(receipt).toMatchObject({status: 'PLACED', fulfillmentStatus: 'SHIPPED', payment: {status: 'VOIDED'}});
    await expect(db.order.update({where: {id: order.id}, data: {totalMinor: 1}})).rejects.toThrow(/immutable/);
    await expect(db.order.delete({where: {id: order.id}})).rejects.toThrow(/immutable/);
    const item = {quoteId_variantId: {quoteId: quote.id, variantId: source.variant.id}};
    await expect(db.checkoutItem.update({where: item, data: {unitPriceMinor: 1}})).rejects.toThrow(/immutable/);
    await expect(db.checkoutItem.delete({where: item})).rejects.toThrow(/immutable/);
    await expect(db.checkoutItem.create({data: {...itemData(source, quote.id), variantId: randomUUID(), cartLineId: randomUUID()}}))
      .rejects.toThrow(/immutable/);
    await expect(db.checkoutQuote.update({where: {id: quote.id}, data: {consumedAt: null}})).rejects.toThrow(/immutable/);
    await expect(db.checkoutQuote.update({where: {id: quote.id}, data: {shippingMinor: 10}})).rejects.toThrow(/immutable/);
    await expect(db.orderEvent.deleteMany({where: {orderId: order.id}})).rejects.toThrow(/immutable/);
  });

  it('rejects empty, expired, stale or inconsistent quotes and rolls back a claim with its transaction', async () => {
    const source = await basket();
    const empty = await openQuote(source);
    await expect(db.order.create({data: receiptData(source, empty)})).rejects.toThrow(/totals/);
    const issuedAt = new Date('2020-01-01T12:00:00Z');
    const expired = await pricedQuote(source, {issuedAt});
    await expect(db.order.create({data: {...receiptData(source, expired), placedAt: issuedAt}})).rejects.toThrow(/QUOTE_EXPIRED/);
    const quote = await pricedQuote(source);
    const data = receiptData(source, quote);
    await expect(db.order.create({data: {...data, totalMinor: 1}})).rejects.toThrow(/totals/);
    await expect(db.$transaction(async tx => {
      await tx.order.create({data});
      throw new Error('roll back the entire checkout');
    })).rejects.toThrow(/roll back/);
    expect((await db.checkoutQuote.findUniqueOrThrow({where: {id: quote.id}})).consumedAt).toBeNull();
    expect(await db.checkoutItem.count({where: {quoteId: quote.id, orderId: null}})).toBe(1);
    expect(await lookupCheckoutResult(db, source.userId, data.idempotencyKey, payloadHash)).toEqual({kind: 'missing'});
    await db.cartLine.update({where: {id: source.line.id}, data: {quantity: 3}});
    await expect(db.order.create({data})).rejects.toThrow(/CART_CHANGED/);
  });

  it('claims a quote exactly once under simultaneous requests with different keys', async () => {
    const source = await basket();
    const quote = await pricedQuote(source);
    const outcomes = await Promise.allSettled([randomUUID(), randomUUID()].map(key =>
      db.order.create({data: receiptData(source, quote, key)})
    ));
    expect(outcomes.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(await db.order.count({where: {quoteId: quote.id}})).toBe(1);
    expect(await db.checkoutItem.count({where: {quoteId: quote.id, orderId: {not: null}}})).toBe(1);
  });

  it('commits just one receipt for simultaneous requests with the same actor and key on different quotes', async () => {
    const source = await basket();
    const quotes = await Promise.all([pricedQuote(source), pricedQuote(source)]);
    const key = randomUUID();
    const outcomes = await Promise.allSettled(quotes.map(quote =>
      db.order.create({data: receiptData(source, quote, key)})
    ));
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const receipt = await db.order.findFirstOrThrow({where: {customerId: source.customerId, idempotencyKey: key},
      include: {payment: true, events: true}});
    expect(receipt).toMatchObject({payment: {status: 'PENDING'}, events: [{kind: 'PLACED'}]});
    const unused = quotes.find(quote => quote.id !== receipt.quoteId)!;
    expect((await db.checkoutQuote.findUniqueOrThrow({where: {id: unused.id}})).consumedAt).toBeNull();
    expect(await db.checkoutItem.count({where: {quoteId: unused.id, orderId: null}})).toBe(1);
    expect(await lookupCheckoutResult(db, source.userId, key, payloadHash)).toEqual({kind: 'replay', orderId: receipt.id});
  });

  it('serializes line repricing against order creation using a previous transaction snapshot', async () => {
    const source = await basket();
    const quote = await pricedQuote(source);
    const reading = Promise.withResolvers<void>();
    const edited = Promise.withResolvers<void>();
    const attempt = db.$transaction(async tx => {
      await tx.checkoutQuote.findUniqueOrThrow({where: {id: quote.id}});
      reading.resolve();
      await edited.promise;
      return tx.order.create({data: receiptData(source, quote)});
    }, {isolationLevel: 'RepeatableRead', timeout: 10000});
    const rejected = expect(attempt).rejects.toThrow();
    await reading.promise;
    try {
      await db.checkoutItem.update({where: {quoteId_variantId: {quoteId: quote.id, variantId: source.variant.id}},
        data: {discountMinor: 10n}});
    } finally {
      edited.resolve();
    }
    await rejected;
    expect(await db.order.count({where: {quoteId: quote.id}})).toBe(0);
    expect((await db.checkoutQuote.findUniqueOrThrow({where: {id: quote.id}})).consumedAt).toBeNull();
  });

  it('scopes keys to the actor and replays a committed result after its original quote has expired', async () => {
    const first = await basket();
    const other = await basket();
    const key = 'same-test-key';
    const otherQuote = await pricedQuote(other);
    // Use the database clock at setup and wait only for the last part of a real 15-minute window.
    const expiresAt = new Date((await databaseTime()).getTime() + 3000);
    const quote = await pricedQuote(first, {issuedAt: new Date(expiresAt.getTime() - 900000)});
    const order = await db.order.create({data: receiptData(first, quote, key)});
    expect(await lookupCheckoutResult(db, other.userId, key, payloadHash)).toEqual({kind: 'missing'});
    const second = await db.order.create({data: receiptData(other, otherQuote, key)});
    expect(second.id).not.toBe(order.id);
    const unused = await pricedQuote(first);
    await expect(db.order.create({data: receiptData(first, unused, key)})).rejects.toMatchObject({code: 'P2002'});
    expect((await db.checkoutQuote.findUniqueOrThrow({where: {id: unused.id}})).consumedAt).toBeNull();
    await db.$queryRaw`SELECT 1 AS done FROM pg_sleep(greatest(0, extract(epoch FROM (${expiresAt}::timestamptz - clock_timestamp())))::float8 + 0.01)`;
    const [window] = await db.$queryRaw<{expired: boolean}[]>`
      SELECT "expiresAt" <= clock_timestamp() AS expired FROM "CheckoutQuote" WHERE id = ${quote.id}::uuid
    `;
    expect(window.expired).toBe(true);
    expect(await lookupCheckoutResult(db, first.userId, key, payloadHash)).toEqual({kind: 'replay', orderId: order.id});
    expect(await lookupCheckoutResult(db, first.userId, key, 'a'.repeat(64))).toEqual({kind: 'conflict', code: 'IDEMPOTENCY_CONFLICT'});
  }, 15000);
});
