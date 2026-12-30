import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import uk from '../../messages/uk.json';
import en from '../../messages/en.json';
import type {StoreSession} from '@/lib/auth';
import {basket, buyer, databaseTime, db, setupCommerce, teardownCommerce} from './commerce-fixture';

vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({getDatabase: () => db}));
vi.mock('@/server/auth/store-session', () => ({readStoreAuth: async () => ({session})}));
const pending: Promise<void>[] = [];
vi.mock('@netlify/functions', () => ({getContext: () => ({waitUntil: (job: Promise<void>) => pending.push(job)})}));
const {editProfile, forCheckout, readProfile} = await import('@/server/account/profile');
const {checkoutQuote} = await import('@/server/checkout/checkout-quote');
const {getCartPresentationBatch} = await import('@/server/cart/presentation');
const {priceBasket} = await import('@/server/pricing/price-basket');
const {readOrderSuccess} = await import('@/server/checkout/success');
const {placeOrder, reconcileRejectedOrder} = await import('@/server/checkout/place-order');
const {POST: submit} = await import('@/app/api/checkout/route');
const {POST: quotePost} = await import('@/app/api/checkout/quote/route');

let session: StoreSession = {status: 'guest'};
const address = {countryCode: 'UA', city: 'Kyiv', addressLine1: '1 Demo Street'};
beforeAll(setupCommerce, 30000);
afterAll(teardownCommerce);

async function shoppingCart() {
  const source = await basket();
  await db.productTranslation.create({data: {productId: source.productId, locale: 'en', name: 'Radio', description: 'Demo radio'}});
  return source;
}

async function prepared(userId: string, couponCode?: string, clock?: () => Date) {
  const profile = await readProfile(db, userId);
  const saved = await editProfile(db, userId, {kind: 'checkout', revision: forCheckout(profile!).revision, details: {
    names: {given: 'Demo', family: 'Buyer', middle: ''}, contacts: {email: 'buyer@example.test', phone: ''},
    fields: {...address, region: '', addressLine2: '', postalCode: ''}
  }});
  expect(saved.status).toBe('saved');
  const initial = await checkoutQuote(db, userId, {kind: 'review', locale: 'en'}, clock);
  if (initial.kind !== 'quote') throw new Error(JSON.stringify(initial));
  const edited = await checkoutQuote(db, userId, {kind: 'edit', locale: 'en', seen: {id: initial.id, revision: initial.revision},
    changes: {address, couponCode}}, clock);
  if (edited.kind !== 'quote') throw new Error(JSON.stringify(edited));
  return {id: edited.id, revision: edited.revision};
}

async function confirmed(userId: string, couponCode?: string, clock?: () => Date) {
  const seen = await prepared(userId, couponCode, clock);
  const accepted = await checkoutQuote(db, userId, {kind: 'confirm', terms: true, privacy: true, locale: 'en', seen}, clock);
  if (accepted.kind !== 'quote' || !accepted.confirmed) throw new Error(JSON.stringify(accepted));
  return {quoteId: accepted.id, quoteRevision: accepted.revision, recipientName: 'Demo Buyer', contactEmail: 'buyer@example.test'};
}

async function prepareCompetingOrders(actors: {userId: string}[], couponCode?: string) {
  // Finish each buyer's quote transactions before racing the two order submissions.
  const payloads = [];
  for (const actor of actors) payloads.push(await confirmed(actor.userId, couponCode));
  return payloads;
}

function request(body: unknown, key?: string, path = '/api/checkout') {
  const origin = 'http://localhost:3000';
  const headers = new Headers({origin, 'content-type': 'application/json', 'x-store-locale': 'en'});
  if (key) headers.set('Idempotency-Key', key);
  return new Request(origin + path, {method: 'POST', headers, body: JSON.stringify(body)});
}

function login(id: string) {
  session = {status: 'authenticated', user: {id, name: 'Buyer'}, expiresAt: '2100-01-01T00:00:00Z'};
}

function attempt(owner: string, payload: unknown, key: string) {
  const req = request(payload, key);
  req.headers.set('x-checkout-user', owner);
  return submit(req);
}

describe('atomic demo order placement', () => {
  it.each([
    {slug: 'vector-mini', code: 'PAIR10', markdown: 0, unit: '200', line: '360', discount: 40n, coupon: 36n, payable: 324n},
    {slug: 'arco-studio', code: 'SALE10', markdown: 1500, unit: '170', line: '340', discount: 60n, coupon: 34n, payable: 306n}
  ])('uses a single product discount from guest cart to receipt for $slug', async ({slug, code, markdown, unit, line, discount, coupon, payable}) => {
    const actor = await shoppingCart();
    const variantId = actor.variant.id;
    await db.product.update({where: {id: actor.productId}, data: {slug}});
    if (markdown) await db.variantMarkdown.create({data: {variantId, basisPoints: markdown}});
    await db.coupon.create({data: {code, currency: 'USD', percentBps: 1000}});
    const guest = (quantity: number) => getCartPresentationBatch(db, null, 'en', {version: '0', lines: [{variantId, quantity}]});
    const single = await guest(1);
    expect(single).toMatchObject({lines: [{lineTotal: {minor: unit}}]});
    if (single === 'cartChanged') throw new Error('Unexpected guest cart change');
    expect(single.lines[0].quantityPrice?.minor).toBe(markdown ? undefined : '180');
    expect(await guest(2)).toMatchObject({lines: [{lineTotal: {minor: line}}]});
    expect(await priceBasket(db, {locale: 'en', lines: [{variantId, quantity: 2}], couponCode: code}))
      .toMatchObject({lineDiscount: {minor: String(discount)}, couponDiscount: {minor: String(coupon)}, total: {minor: String(payable)}});
    const payload = await confirmed(actor.userId, code);
    const result = await placeOrder(db, actor.userId, randomUUID(), payload);
    if (result.kind !== 'placed') throw new Error(result.kind);
    const receipt = await db.order.findUniqueOrThrow({where: {id: result.orderId}, include: {items: true, quote: true}});
    expect(receipt).toMatchObject({subtotalMinor: 400n, discountMinor: discount + coupon, totalMinor: payable + 500n,
      quote: {couponDiscountMinor: coupon}, items: [{quantity: 2, unitPriceMinor: 200n, discountMinor: discount}]});
  });

  it.each([-1_800_000, 60_000])('uses PostgreSQL for review, confirmation and placement with Node offset by %i ms', async offset => {
    const actor = await shoppingCart();
    const now = await databaseTime();
    vi.useFakeTimers({toFake: ['Date'], now: now.getTime() + offset});
    try {
      const payload = await confirmed(actor.userId);
      const result = await placeOrder(db, actor.userId, randomUUID(), payload);
      expect(result.kind).toBe('placed');
      const quote = await db.checkoutQuote.findUniqueOrThrow({where: {id: payload.quoteId}});
      expect(quote.issuedAt.getTime()).toBeGreaterThanOrEqual(now.getTime());
      expect(quote.issuedAt.getTime()).toBeLessThanOrEqual((await databaseTime()).getTime());
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves one order and stock deduction when both the receipt response and diagnostics delivery fail', async () => {
    const {checkoutPost} = await import('@/server/checkout/http');
    const profile = await import('@/server/diagnostics/profile');
    const actor = await shoppingCart();
    const payload = await confirmed(actor.userId), key = randomUUID();
    login(actor.userId);
    const transport = vi.fn().mockRejectedValue(new Error('Delivery blocked'));
    vi.stubGlobal('fetch', transport);
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    const target = vi.spyOn(profile, 'diagnosticsProfile').mockReturnValue({
      environment: 'preview', release: 'c'.repeat(40), endpoint: 'https://fixture.invalid/', key: 'fixture'
    });
    try {
      const lost = await checkoutPost('/api/checkout', request(payload, key), async userId => {
        await placeOrder(db, userId, key, payload);
        throw new Error('Simulated interruption after commit');
      });
      expect(lost.status).toBe(503);
      await Promise.all(pending);
      expect(transport).toHaveBeenCalledOnce();
      const retry = await submit(request(payload, key));
      expect(retry.status).toBe(200);
      const orders = await db.order.findMany({where: {customerId: actor.customerId}, select: {id: true}});
      expect(orders).toHaveLength(1);
      expect(await retry.json()).toEqual({orderId: orders[0].id});
      expect((await db.productVariant.findUniqueOrThrow({where: {id: actor.variant.id}})).stock).toBe(6);
      expect(transport).toHaveBeenCalledOnce();
    } finally {
      await Promise.all(pending.splice(0));
      target.mockRestore();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('releases a superseded attempt only for the signed-in owner without modifying the replacement', async () => {
    const actor = await shoppingCart(), other = await shoppingCart();
    await db.productTranslation.create({data: {productId: actor.productId, locale: 'uk', name: 'Radio', description: 'Demo radio'}});
    const payload = await confirmed(actor.userId), key = randomUUID();
    const replacement = await checkoutQuote(db, actor.userId, {kind: 'review', locale: 'uk'});
    expect(replacement).toMatchObject({reason: 'localeChanged'});
    const draft = () => db.checkoutDraft.findUniqueOrThrow({where: {customerId: actor.customerId}, include: {quote: true}});
    const fresh = await draft();
    expect(fresh.quoteId).not.toBe(payload.quoteId);
    session = {status: 'guest'};
    const expired = await attempt(actor.userId, payload, key);
    expect(expired.status).toBe(401);
    expect(expired.headers.has('x-checkout-outcome')).toBe(false);
    login(other.userId);
    const switched = await attempt(actor.userId, payload, key);
    expect(switched.status).toBe(403);
    expect(switched.headers.has('x-checkout-outcome')).toBe(false);
    expect(await switched.json()).toEqual({code: 'FORBIDDEN', message: en.CheckoutErrors.FORBIDDEN});
    login(actor.userId);
    const stale = await attempt(actor.userId, payload, key);
    expect(stale.status).toBe(409);
    expect(stale.headers.get('x-checkout-outcome')).toBe('not-placed');
    expect(stale.headers.get('cache-control')).toContain('no-store');
    expect(await stale.json()).toEqual({code: 'QUOTE_SUPERSEDED', message: en.CheckoutErrors.QUOTE_SUPERSEDED});
    expect(await draft()).toEqual(fresh);
    expect(await db.cartLine.findUnique({where: {id: actor.line.id}})).toMatchObject({quantity: 2});
    expect(await db.order.count({where: {customerId: actor.customerId}})).toBe(0);
  });

  it('retires the rejected revision before review even if stock returns and a delayed request arrives', async () => {
    const actor = await shoppingCart();
    const payload = await confirmed(actor.userId), key = randomUUID();
    const stock = (value: number) => db.productVariant.update({where: {id: actor.variant.id}, data: {stock: value}});
    const notificationCount = await db.orderNotification.count();
    await stock(0);
    login(actor.userId);
    const rejected = await attempt(actor.userId, payload, key);
    expect(rejected.headers.get('x-checkout-outcome')).toBe('not-placed');
    expect(await rejected.json()).toMatchObject({code: 'OUT_OF_STOCK'});
    await stock(8);
    const review = await checkoutQuote(db, actor.userId, {kind: 'review', locale: 'en'});
    if (review.kind !== 'quote') throw new Error('Expected an updated offer');
    expect(review).toMatchObject({id: payload.quoteId, confirmed: false});
    expect(review.revision).not.toBe(payload.quoteRevision);
    const seen = {id: review.id, revision: review.revision};
    expect(await checkoutQuote(db, actor.userId, {kind: 'confirm', seen, locale: 'en', terms: true, privacy: true}))
      .toMatchObject({confirmed: true});
    const late = await attempt(actor.userId, payload, key);
    expect(late.headers.get('x-checkout-outcome')).toBe('not-placed');
    expect(await db.orderNotification.count()).toBe(notificationCount);
    expect(await db.order.count({where: {customerId: actor.customerId}})).toBe(0);
    expect(await db.productVariant.findUnique({where: {id: actor.variant.id}})).toMatchObject({stock: 8});
    const current = {...payload, quoteRevision: review.revision};
    const currentKey = randomUUID();
    expect((await attempt(actor.userId, current, currentKey)).status).toBe(201);
    const conflict = await attempt(actor.userId, {...current, recipientName: 'Different'}, currentKey);
    expect(conflict.status).toBe(409);
    expect(conflict.headers.has('x-checkout-outcome')).toBe(false);
    expect(await conflict.json()).toMatchObject({code: 'IDEMPOTENCY_CONFLICT'});
    expect(await db.orderNotification.count()).toBe(notificationCount + 1);
  });

  it('waits behind a committing placement and reconciles its exact receipt before allowing review', async () => {
    const actor = await shoppingCart(), key = randomUUID();
    const payload = await confirmed(actor.userId);
    const locked = Promise.withResolvers<void>(), placing = Promise.withResolvers<void>();
    const blocker = db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "ProductVariant" WHERE id = ${actor.variant.id}::uuid FOR UPDATE`;
      locked.resolve();
      const deadline = Date.now() + 3000;
      for (;;) {
        const [row] = await tx.$queryRaw<{placing: boolean; checking: boolean}[]>`
          WITH waiting AS (SELECT pid, pg_blocking_pids(pid) AS blockers FROM pg_locks WHERE NOT granted)
          SELECT COUNT(*) > 0 AS placing, EXISTS (
            SELECT FROM waiting waiter, waiting purchase
            WHERE pg_backend_pid() = ANY(purchase.blockers) AND purchase.pid = ANY(waiter.blockers)) AS checking
          FROM waiting WHERE pg_backend_pid() = ANY(blockers)`;
        if (row.placing) placing.resolve();
        if (row.checking) return;
        if (Date.now() >= deadline) throw new Error('Expected placement and reconciliation to wait in order');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    });
    const [, placed, checked] = await Promise.all([blocker,
      locked.promise.then(() => placeOrder(db, actor.userId, key, payload)),
      placing.promise.then(() => reconcileRejectedOrder(db, actor.userId, key, payload))]);
    expect(placed.kind).toBe('placed');
    expect(checked).toEqual({...placed, kind: 'replay'});
    expect(await db.order.count({where: {customerId: actor.customerId}})).toBe(1);
    expect(await db.productVariant.findUnique({where: {id: actor.variant.id}})).toMatchObject({stock: 6});
  });

  it('requires two literal acknowledgements before any stock, coupon, order or notification effect', async () => {
    const actor = await shoppingCart();
    const code = 'ONCE-' + randomUUID().toUpperCase();
    await db.coupon.create({data: {code, currency: 'USD', fixedMinor: 50n, maxUses: 1}});
    const seen = await prepared(actor.userId, code);
    const payload = {quoteId: seen.id, quoteRevision: seen.revision, recipientName: 'Demo Buyer', contactEmail: 'buyer@example.test'};
    const key = randomUUID();
    const notifications = await db.orderNotification.count();
    const confirm = (flags: object, language: 'uk' | 'en' = 'en') => {
      const req = request({kind: 'confirm', locale: 'en', seen, ...flags}, undefined, '/api/checkout/quote');
      req.headers.set('x-store-locale', language);
      return quotePost(req);
    };
    login(actor.userId);
    for (const [i, flags] of [{}, {terms: true}, {privacy: true}, {terms: false, privacy: true},
      {terms: true, privacy: false}, {terms: 'true', privacy: true}, {terms: true, privacy: 1}].entries()) {
      const locale = i % 2 ? 'uk' : 'en';
      const response = await confirm(flags, locale);
      expect(response.status).toBe(409);
      expect(response.headers.get('cache-control')).toContain('no-store');
      expect(await response.json()).toEqual({code: 'QUOTE_CONFIRMATION_REQUIRED',
        message: (locale === 'uk' ? uk : en).CheckoutErrors.QUOTE_CONFIRMATION_REQUIRED});
      expect(await placeOrder(db, actor.userId, key, payload)).toEqual({kind: 'rejected', code: 'QUOTE_CONFIRMATION_REQUIRED'});
    }
    expect((await confirm({terms: true, privacy: true, newsletter: true})).status).toBe(400);
    expect(await db.checkoutDraft.findUnique({where: {customerId: actor.customerId}})).toMatchObject({confirmedRevision: null});
    expect(await db.order.count({where: {customerId: actor.customerId}})).toBe(0);
    expect(await db.orderNotification.count()).toBe(notifications);
    expect(await db.productVariant.findUnique({where: {id: actor.variant.id}})).toMatchObject({stock: 8});
    expect(await db.cartLine.findUnique({where: {id: actor.line.id}})).toMatchObject({quantity: 2});
    expect(await db.coupon.findUnique({where: {code}})).toMatchObject({erasedUses: 0});
    expect(await (await confirm({terms: true, privacy: true})).json()).toMatchObject({...seen, confirmed: true});
    const first = await submit(request(payload, key));
    expect(first.status).toBe(201);
    const retry = await submit(request(payload, key));
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(await first.json());
    expect(await db.order.count({where: {quote: {couponCode: code}}})).toBe(1);
    expect(await db.orderNotification.count()).toBe(notifications + 1);
    expect(await db.newsletterPreference.count({where: {userId: actor.userId}})).toBe(0);
  });

  it('persists one frozen receipt, pending payment, event and notification; identical concurrent requests return the same ID', async () => {
    const actor = await shoppingCart();
    const code = 'DEMO-' + randomUUID().toUpperCase();
    await db.coupon.create({data: {code, currency: 'USD', percentBps: 1000}});
    const payload = await confirmed(actor.userId, code);
    const key = randomUUID();
    const pair = await Promise.all([placeOrder(db, actor.userId, key, payload), placeOrder(db, actor.userId, key, payload)]);
    expect(pair.map(r => r.kind).sort()).toEqual(['placed', 'replay']);
    const first = pair[0];
    if (first.kind === 'rejected') throw new Error(first.code);
    expect(pair[1]).toHaveProperty('orderId', first.orderId);
    const receipt = await db.order.findUniqueOrThrow({where: {id: first.orderId},
      include: {items: true, quote: true, payment: true, events: true, notification: true}});
    expect(receipt).toMatchObject({subtotalMinor: 400n, discountMinor: 40n, totalMinor: 860n, status: 'PLACED',
      payment: {status: 'PENDING'}, events: [{kind: 'PLACED'}], notification: {deliveredAt: null, method: 'email'},
      quote: {consumedAt: receipt.placedAt, shippingAddress: address, couponCode: code},
      items: [{sku: actor.variant.sku, quantity: 2, options: {color: 'blue'}, productName: 'Radio'}]});
    expect(await db.cartLine.count({where: {customerId: actor.customerId}})).toBe(0);
    expect((await db.productVariant.findUniqueOrThrow({where: {id: actor.variant.id}})).stock).toBe(6);
    expect(await placeOrder(db, actor.userId, key, {...payload, contactEmail: 'changed@example.test'}))
      .toEqual({kind: 'rejected', code: 'IDEMPOTENCY_CONFLICT'});
  });

  it('requires saved contacts and the quoted address, then replays after the profile changes', async () => {
    const actor = await shoppingCart();
    const payload = await confirmed(actor.userId);
    const key = randomUUID();
    const rejected = {kind: 'rejected', code: 'DETAILS_NOT_SAVED'};
    expect(await placeOrder(db, actor.userId, key, {...payload, contactEmail: 'different@example.test'})).toEqual(rejected);
    const where = {customerId: actor.customerId, city: address.city};
    await db.customerAddress.updateMany({where, data: {city: 'Changed'}});
    expect(await placeOrder(db, actor.userId, key, payload)).toEqual(rejected);
    expect(await db.order.count({where: {customerId: actor.customerId}})).toBe(0);
    await db.customerAddress.updateMany({where: {...where, city: 'Changed'}, data: {city: address.city}});
    const placed = await placeOrder(db, actor.userId, key, payload);
    expect(placed.kind).toBe('placed');
    await db.customer.update({where: {id: actor.customerId}, data: {lastName: 'Changed'}});
    expect(await placeOrder(db, actor.userId, key, payload)).toEqual({...placed, kind: 'replay'});
  });

  it('serves the frozen success receipt only to its owner and rejects missing or malformed order IDs', async () => {
    const actor = await shoppingCart();
    const result = await placeOrder(db, actor.userId, randomUUID(), await confirmed(actor.userId));
    if (result.kind !== 'placed') throw new Error('Expected a placed demo order');
    await db.productTranslation.updateMany({where: {productId: actor.productId}, data: {name: 'Changed catalog name'}});
    const receipt = await readOrderSuccess(db, actor.userId, result.orderId, 'en');
    expect(receipt).toMatchObject({id: result.orderId, total: {currency: 'USD', minor: '900'}, shipping: {minor: '500'},
      items: [{sku: actor.variant.sku, name: 'Radio', quantity: 2, amount: {minor: '400'}}]});
    expect(await readOrderSuccess(db, (await buyer()).userId, result.orderId, 'en')).toBeNull();
    expect(await readOrderSuccess(db, actor.userId, randomUUID(), 'en')).toBeNull();
    expect(await readOrderSuccess(db, actor.userId, 'bad-id', 'en')).toBeNull();
  });

  it('rejects a checkout tab whose signed-in account has changed', async () => {
    const actor = await shoppingCart();
    login(actor.userId);
    for (const [handler, path] of [[quotePost, '/api/checkout/quote'], [submit, '/api/checkout']] as const) {
      const stale = request({kind: 'review', locale: 'en'}, randomUUID(), path);
      stale.headers.set('X-Checkout-User', (await buyer()).userId);
      expect((await handler(stale)).status).toBe(403);
    }
    expect(await db.checkoutDraft.count({where: {customerId: actor.customerId}})).toBe(0);
  });

  it('allows only one of two different keys to claim a quote and preserves a later cart addition on retry after expiry', async () => {
    const actor = await shoppingCart();
    const issue = new Date((await databaseTime()).getTime() - 15 * 60_000 + 3000);
    const payload = await confirmed(actor.userId, undefined, () => issue);
    const keys = [randomUUID(), randomUUID()];
    const results = await Promise.all(keys.map(key => placeOrder(db, actor.userId, key, payload)));
    const winner = results.findIndex(r => r.kind === 'placed');
    expect(winner).toBeGreaterThanOrEqual(0);
    expect(results[1 - winner]).toEqual({kind: 'rejected', code: 'QUOTE_USED'});
    await db.cartLine.create({data: {customerId: actor.customerId, variantId: actor.variant.id, quantity: 3}});
    await db.$executeRaw`SELECT pg_sleep(GREATEST(0, extract(epoch FROM (
      (SELECT "expiresAt" FROM "CheckoutQuote" WHERE id = ${payload.quoteId}::uuid) - clock_timestamp()))))`;
    const replay = await placeOrder(db, actor.userId, keys[winner], payload);
    expect(replay).toMatchObject({...results[winner], kind: 'replay'});
    expect(await db.cartLine.findFirst({where: {customerId: actor.customerId}})).toMatchObject({quantity: 3});
  });

  it('places only the saved payload in a race, rejects conflicting retries and scopes the key to one customer', async () => {
    const first = await shoppingCart(), other = await shoppingCart(), key = randomUUID();
    const payload = await confirmed(first.userId);
    const results = await Promise.all([payload, {...payload, recipientName: 'Unsaved name'}].map(body =>
      placeOrder(db, first.userId, key, body)));
    expect(results.filter(r => r.kind === 'placed')).toHaveLength(1);
    // The unsaved request can reach validation before the valid one commits.
    expect(['DETAILS_NOT_SAVED', 'IDEMPOTENCY_CONFLICT']).toContain(results.find(r => r.kind === 'rejected')?.code);
    expect(await placeOrder(db, first.userId, key, {...payload, recipientName: 'Unsaved name'}))
      .toEqual({kind: 'rejected', code: 'IDEMPOTENCY_CONFLICT'});
    expect((await placeOrder(db, other.userId, key, await confirmed(other.userId))).kind).toBe('placed');
    expect(await db.order.count({where: {idempotencyKey: key}})).toBe(2);
  });

  it('rolls back stock if the quote expires while placement waits for the inventory lock', async () => {
    const actor = await shoppingCart();
    const issue = new Date((await databaseTime()).getTime() - 15 * 60_000 + 2200);
    const payload = await confirmed(actor.userId, undefined, () => issue);
    const locked = Promise.withResolvers<void>();
    const blocker = db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "ProductVariant" WHERE id = ${actor.variant.id}::uuid FOR UPDATE`;
      locked.resolve();
      const deadline = Date.now() + 3000;
      for (;;) {
        const [row] = await tx.$queryRaw<{waiting: boolean}[]>`SELECT EXISTS (
          SELECT FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS waiting`;
        if (row.waiting) break;
        if (Date.now() >= deadline) throw new Error('Placement did not wait for inventory');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      await tx.$executeRaw`SELECT pg_sleep(GREATEST(0, extract(epoch FROM (
        (SELECT "expiresAt" FROM "CheckoutQuote" WHERE id = ${payload.quoteId}::uuid) - clock_timestamp()))))`;
    });
    const [, result] = await Promise.all([blocker, locked.promise.then(() => placeOrder(db, actor.userId, randomUUID(), payload))]);
    expect(result).toEqual({kind: 'rejected', code: 'QUOTE_EXPIRED'});
    expect(await db.order.count({where: {customerId: actor.customerId}})).toBe(0);
    expect((await db.productVariant.findUniqueOrThrow({where: {id: actor.variant.id}})).stock).toBe(8);
  });

  it.each([1, 2])('sells the final %i units only once across two customers', async quantity => {
    const owner = await shoppingCart(), second = await buyer();
    await db.productVariant.update({where: {id: owner.variant.id}, data: {stock: quantity}});
    await db.cartLine.update({where: {id: owner.line.id}, data: {quantity}});
    await db.cartLine.create({data: {customerId: second.customerId, variantId: owner.variant.id, quantity}});
    const actors = [owner, second];
    const payloads = await prepareCompetingOrders(actors);
    const sameKey = randomUUID();
    const results = await Promise.all(actors.map((actor, i) => placeOrder(db, actor.userId, sameKey, payloads[i])));
    expect(results.filter(r => r.kind === 'placed')).toHaveLength(1);
    expect(results).toContainEqual({kind: 'rejected', code: 'OUT_OF_STOCK'});
    const loser = actors[results.findIndex(r => r.kind === 'rejected')];
    expect(await db.cartLine.count({where: {customerId: loser.customerId}})).toBe(1);
    expect((await db.productVariant.findUniqueOrThrow({where: {id: owner.variant.id}})).stock).toBe(0);
  });

  it('honors the final coupon use across independently stocked orders and rolls the losing stock write back', async () => {
    const code = 'LAST-' + randomUUID().toUpperCase();
    await db.coupon.create({data: {code, currency: 'USD', fixedMinor: 50n, maxUses: 1}});
    const actors = await Promise.all([shoppingCart(), shoppingCart()]);
    const payloads = await prepareCompetingOrders(actors, code);
    const orders = await Promise.all(actors.map((actor, i) => placeOrder(db, actor.userId, randomUUID(), payloads[i])));
    expect(orders.filter(o => o.kind === 'placed')).toHaveLength(1);
    expect(orders).toContainEqual({kind: 'rejected', code: 'COUPON_INVALID'});
    const loser = actors[orders.findIndex(o => o.kind === 'rejected')];
    expect((await db.productVariant.findUniqueOrThrow({where: {id: loser.variant.id}})).stock).toBe(8);
    expect(await db.order.count({where: {quote: {couponCode: code}}})).toBe(1);
    expect(await db.checkoutQuote.count({where: {couponCode: code, consumedAt: null}})).toBe(1);

    const winner = actors[orders.findIndex(o => o.kind === 'placed')];
    await db.user.delete({where: {id: winner.userId}});
    expect(await db.order.count({where: {quote: {couponCode: code}}})).toBe(0);
    expect((await db.coupon.findUniqueOrThrow({where: {code}})).erasedUses).toBe(1);
    expect((await db.productVariant.findUniqueOrThrow({where: {id: winner.variant.id}})).stock).toBe(6);
    const retry = await placeOrder(db, loser.userId, randomUUID(), payloads[actors.indexOf(loser)]);
    expect(retry).toEqual({kind: 'rejected', code: 'COUPON_INVALID'});
  });

  it('rechecks per-customer usage, coupon amount and SKU markdowns before committing', async () => {
    const actor = await shoppingCart();
    const code = 'CUSTOMER-' + randomUUID().toUpperCase();
    await db.coupon.create({data: {code, currency: 'USD', percentBps: 1000, maxUsesPerCustomer: 1}});
    const first = await confirmed(actor.userId, code);
    await db.coupon.update({where: {code}, data: {percentBps: 2000}});
    expect(await placeOrder(db, actor.userId, randomUUID(), first)).toEqual({kind: 'rejected', code: 'COUPON_INVALID'});
    await db.coupon.update({where: {code}, data: {percentBps: 1000}});
    await db.variantMarkdown.create({data: {variantId: actor.variant.id, basisPoints: 3000}});
    expect(await placeOrder(db, actor.userId, randomUUID(), first)).toEqual({kind: 'rejected', code: 'PRICE_CHANGED'});
    await db.variantMarkdown.delete({where: {variantId: actor.variant.id}});
    expect(await placeOrder(db, actor.userId, randomUUID(), first)).toHaveProperty('kind', 'placed');
    await db.cartLine.create({data: {customerId: actor.customerId, variantId: actor.variant.id, quantity: 1}});
    // Let a second quote be confirmed, then restore the original limit before placement.
    await db.coupon.update({where: {code}, data: {maxUsesPerCustomer: 2}});
    const second = await confirmed(actor.userId, code);
    await db.coupon.update({where: {code}, data: {maxUsesPerCustomer: 1}});
    expect(await placeOrder(db, actor.userId, randomUUID(), second)).toEqual({kind: 'rejected', code: 'COUPON_INVALID'});
  });

  it('keeps all rows intact after a late notification write fails and permits a retry with the same key', async () => {
    const actor = await shoppingCart(), extra = await shoppingCart(), key = randomUUID();
    await db.cartLine.create({data: {customerId: actor.customerId, variantId: extra.variant.id, quantity: 1}});
    const payload = await confirmed(actor.userId);
    // Only this disposable test schema receives the temporary constraint.
    await db.$executeRaw`ALTER TABLE "OrderNotification" ADD CONSTRAINT fixture_reject_queue CHECK (false) NOT VALID`;
    try { await expect(placeOrder(db, actor.userId, key, payload)).rejects.toThrow(); }
    finally { await db.$executeRaw`ALTER TABLE "OrderNotification" DROP CONSTRAINT fixture_reject_queue`; }
    expect(await db.order.count({where: {customerId: actor.customerId}})).toBe(0);
    expect(await db.checkoutQuote.findUnique({where: {id: payload.quoteId}})).toMatchObject({consumedAt: null});
    expect(await db.cartLine.findUnique({where: {id: actor.line.id}})).toMatchObject({version: actor.line.version, quantity: 2});
    expect((await db.productVariant.findUniqueOrThrow({where: {id: actor.variant.id}})).stock).toBe(8);
    expect(await db.cartLine.count({where: {customerId: actor.customerId}})).toBe(2);
    expect((await db.productVariant.findUniqueOrThrow({where: {id: extra.variant.id}})).stock).toBe(8);
    expect(await placeOrder(db, actor.userId, key, payload)).toHaveProperty('kind', 'placed');
    expect(await db.cartLine.count({where: {customerId: actor.customerId}})).toBe(0);
  });

  it('retries a serialization failure reported at commit and produces exactly one receipt and notification', async () => {
    const actor = await shoppingCart(), payload = await confirmed(actor.userId);
    // A deferred trigger fails the first COMMIT only. Sequence advancement survives the rollback.
    await db.$executeRaw`CREATE SEQUENCE fixture_commit_attempt`;
    await db.$executeRaw`CREATE FUNCTION fixture_retry_first_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF nextval('fixture_commit_attempt') = 1 THEN
          RAISE EXCEPTION 'concurrent checkout' USING ERRCODE = '40001';
        END IF;
        RETURN NULL;
      END; $$`;
    await db.$executeRaw`CREATE CONSTRAINT TRIGGER fixture_commit_conflict AFTER INSERT ON "OrderNotification"
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fixture_retry_first_commit()`;
    try {
      const placed = await placeOrder(db, actor.userId, randomUUID(), payload);
      expect(placed.kind).toBe('placed');
      expect(await db.order.count({where: {customerId: actor.customerId}})).toBe(1);
      expect(await db.orderNotification.count({where: {order: {customerId: actor.customerId}}})).toBe(1);
      expect((await db.productVariant.findUniqueOrThrow({where: {id: actor.variant.id}})).stock).toBe(6);
      expect(await db.$queryRaw`SELECT last_value FROM fixture_commit_attempt`).toEqual([{last_value: 2n}]);
    } finally {
      await db.$executeRaw`DROP TRIGGER fixture_commit_conflict ON "OrderNotification"`;
    }
  });

  it('refuses a stale cart, an unconfirmed revision, a changed base price, and an expired quote', async () => {
    const actor = await shoppingCart(), payload = await confirmed(actor.userId);
    const place = () => placeOrder(db, actor.userId, randomUUID(), payload);
    expect(await placeOrder(db, actor.userId, randomUUID(), {...payload, quoteRevision: '0'}))
      .toEqual({kind: 'rejected', code: 'QUOTE_CONFIRMATION_REQUIRED'});
    await db.productVariant.update({where: {id: actor.variant.id}, data: {priceUsdCents: 300}});
    expect(await place()).toEqual({kind: 'rejected', code: 'PRICE_CHANGED'});
    await db.cartLine.update({where: {id: actor.line.id}, data: {quantity: 3}});
    expect(await place()).toEqual({kind: 'rejected', code: 'CART_CHANGED'});
    expect((await db.cartLine.findUniqueOrThrow({where: {id: actor.line.id}})).quantity).toBe(3);
    const old = await shoppingCart();
    const expired = await confirmed(old.userId, undefined, () => new Date('2020-01-01T00:00:00Z'));
    expect(await placeOrder(db, old.userId, randomUUID(), expired)).toEqual({kind: 'rejected', code: 'QUOTE_EXPIRED'});
  });

  it('accepts same-origin quote and order requests, returns the receipt on replay and isolates accounts', async () => {
    const actor = await shoppingCart(), other = await buyer();
    const payload = await confirmed(actor.userId), key = randomUUID();
    session = {status: 'guest'};
    expect((await submit(request(payload, key))).status).toBe(401);
    login(other.userId);
    expect((await submit(request(payload, key))).status).toBe(403);
    login(actor.userId);
    const response = await quotePost(request({kind: 'review', locale: 'en'}, undefined, '/api/checkout/quote'));
    expect(await response.json()).toMatchObject({id: payload.quoteId, confirmed: true});
    const placed = await submit(request(payload, key));
    expect(placed.status).toBe(201);
    expect(placed.headers.get('cache-control')).toContain('no-store');
    const retry = await submit(request(payload, key));
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(await placed.json());
  });

  it('rejects a quote matching only an older hidden address', async () => {
    const actor = await shoppingCart();
    const payload = await confirmed(actor.userId);
    await db.customerAddress.create({data: {...address, customerId: actor.customerId, city: 'A town'}});
    expect(await placeOrder(db, actor.userId, randomUUID(), payload)).toEqual({kind: 'rejected', code: 'DETAILS_NOT_SAVED'});
  });

  it('updates the existing address and returns only an exact committed retry while throttled', async () => {
    const actor = await shoppingCart();
    const payload = await confirmed(actor.userId);
    expect(await db.customerAddress.findMany({where: {customerId: actor.customerId}})).toMatchObject([
      {id: actor.address.id, ...address}
    ]);
    login(actor.userId);
    const key = randomUUID();
    const placed = await submit(request(payload, key));
    expect(placed.status).toBe(201);
    const {checkLimit} = await import('@/server/limits/store');
    for (let i = 1; i < 60; i++) expect(await checkLimit('checkout', actor.userId)).toBeNull();
    const retry = await submit(request(payload, key));
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(await placed.json());
    expect((await submit(request({...payload, recipientName: 'Changed'}, key))).status).toBe(429);
    expect((await submit(request(payload, randomUUID()))).status).toBe(429);
    expect(await db.order.count({where: {customerId: actor.customerId}})).toBe(1);
  });

  it('throttles repeated checkout requests per signed-in customer and gives a retry time', async () => {
    const actor = await buyer();
    login(actor.userId);
    for (let i = 0; i < 59; i++) expect((await submit(request({}))).status).toBe(400);
    const quote = () => quotePost(request({kind: 'review', locale: 'en'}, undefined, '/api/checkout/quote'));
    expect((await quote()).status).toBe(409);
    const limited = await submit(request({}));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await limited.json()).toMatchObject({code: 'RATE_LIMITED'});
    expect((await quote()).status).toBe(429);
    login((await buyer()).userId);
    expect((await submit(request({}))).status).toBe(400);
  });

  it('rejects invalid contacts, monetary inputs, missing keys, oversized bodies and unexpected origins', async () => {
    const actor = await shoppingCart(), payload = await confirmed(actor.userId);
    login(actor.userId);
    for (const req of [request(payload), request({...payload, totalMinor: 1}, 'key'),
      request({...payload, contactEmail: undefined}, 'key'), request({...payload, contactEmail: 'invalid'}, 'key')]) {
      expect((await submit(req)).status).toBe(400);
    }
    expect((await submit(request({extra: 'x'.repeat(9000)}, 'key'))).status).toBe(413);
    const wrongOrigin = request(payload, 'key');
    wrongOrigin.headers.set('origin', 'https://example.test');
    wrongOrigin.headers.set('x-store-locale', 'uk');
    const denied = await submit(wrongOrigin);
    expect(denied.status).toBe(403);
    expect((await denied.json()).message).toBe(uk.CheckoutErrors.FORBIDDEN);
    expect(await db.order.count({where: {customerId: actor.customerId}})).toBe(0);
  });
});
