import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import type {StoreSession} from '@/lib/auth';
import type {CheckoutQuoteRequest} from '@/lib/checkout-quote';
import {basket, buyer, databaseTime, db, receiptData, setupCommerce, teardownCommerce} from './commerce-fixture';

vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({getDatabase: () => db}));
vi.mock('@/server/auth/store-session', () => ({readStoreAuth: async () => ({session})}));
const {checkoutQuote} = await import('@/server/checkout/checkout-quote');
const {POST} = await import('@/app/api/checkout/quote/route');
const {setManualRate} = await import('@/server/pricing/exchange-rates');
let session: StoreSession = {status: 'guest'};
beforeAll(setupCommerce, 30000);
afterAll(teardownCommerce);

const address = {countryCode: 'UA', city: 'Kyiv', addressLine1: '1 Demo St'};
const issued = Date.parse('2030-03-01T00:00:00.000Z');
const windowMs = 15 * 60_000;
const review = {kind: 'review', locale: 'uk'} as const;
const seen = ({id, revision}: {id: string; revision: string}) => ({id, revision});

async function cart() {
  const source = await basket();
  for (const locale of ['uk', 'en'] as const) {
    await db.productTranslation.create({data: {productId: source.productId, locale, name: locale + ' radio', description: 'Radio'}});
  }
  return source;
}
async function quote(userId: string, request: CheckoutQuoteRequest = review, time = issued) {
  const result = await checkoutQuote(db, userId, request, () => new Date(time));
  if (result.kind !== 'quote') throw new Error(JSON.stringify(result));
  return result;
}

describe('checkout quotes', () => {
  it('carries the chosen demo service through repricing and renews consent without changing the fee', async () => {
    const {userId} = await cart();
    const start = await quote(userId);
    expect(start.carrier).toBe('nova-poshta');
    const local = await quote(userId, {kind: 'edit', locale: 'uk', seen: seen(start), changes: {address, carrier: 'ukrposhta'}});
    const accept = {kind: 'confirm', terms: true, privacy: true, locale: 'uk'} as const;
    expect(await quote(userId, {...accept, seen: seen(local)})).toMatchObject({confirmed: true, carrier: 'ukrposhta'});
    const edit = {kind: 'edit', locale: 'uk', seen: seen(local)} as const;
    await expect(checkoutQuote(db, userId, {...edit, changes: {carrier: 'unsupported'}})).rejects.toThrow();
    const changed = await quote(userId, {...edit, changes: {carrier: 'meest'}});
    expect(changed).toMatchObject({carrier: 'meest', total: local.total, shipping: local.shipping, confirmed: false});
    expect(changed.revision).not.toBe(local.revision);
    expect(await quote(userId)).toMatchObject({carrier: 'meest', revision: changed.revision});
    expect(await quote(userId, {kind: 'review', locale: 'en'})).toMatchObject({carrier: 'meest', shipping: {minor: '500'}});
  });

  it('ties both acknowledgements to the owner, address, coupon, revision and locale', async () => {
    const owner = await cart(), other = await cart();
    const current = (input: CheckoutQuoteRequest) => quote(owner.userId, input);
    const start = await current(review);
    const local = await current({kind: 'edit', locale: 'uk', seen: seen(start), changes: {address}});
    const accept = {kind: 'confirm', terms: true, privacy: true, locale: 'uk'} as const;
    const stored = () => db.checkoutDraft.findUniqueOrThrow({where: {customerId: owner.customerId}});
    await quote(other.userId);
    expect(await checkoutQuote(db, other.userId, {...accept, seen: seen(local)})).toEqual({kind: 'conflict'});
    expect((await stored()).confirmedRevision).toBeNull();
    expect((await current({...accept, seen: seen(local)})).confirmed).toBe(true);
    const moved = await current({kind: 'edit', locale: 'uk', seen: seen(local), changes: {address: {...address, city: 'Lviv'}}});
    expect(moved.confirmed).toBe(false);
    expect(moved.revision).not.toBe(local.revision);
    expect(await checkoutQuote(db, owner.userId, {...accept, seen: seen(local)})).toEqual({kind: 'conflict'});
    expect((await stored()).confirmedRevision).toBeNull();
    expect((await current({...accept, seen: seen(moved)})).confirmed).toBe(true);
    await db.coupon.create({data: {code: 'NEW10', currency: 'UAH', percentBps: 1000}});
    const priced = await current({kind: 'edit', locale: 'uk', seen: seen(moved), changes: {couponCode: 'NEW10'}});
    expect(priced).toMatchObject({couponCode: 'NEW10', confirmed: false});
    expect((await stored()).confirmedRevision).toBeNull();
    expect((await current({...accept, seen: seen(priced)})).confirmed).toBe(true);
    const renewed = await current({...accept, locale: 'en', seen: seen(priced)});
    expect(renewed).toMatchObject({reason: 'localeChanged', confirmed: false});
    expect(renewed.id).not.toBe(priced.id);
    expect(await stored()).toMatchObject({confirmedRevision: null, quoteId: renewed.id});
  });

  it('resumes the issued FX window on refresh, requotes cart and address edits, and reserves no stock', async () => {
    const source = await cart();
    const rate = await setManualRate(db, '40.125');
    const first = await quote(source.userId);
    expect(first).toMatchObject({reason: 'issued', confirmed: false, fx: {version: rate.version},
      subtotal: {currency: 'UAH', minor: '16050'}, issuedAt: new Date(issued).toISOString(),
      expiresAt: new Date(issued + windowMs).toISOString(), lines: [{name: 'uk radio', quantity: 2}]});
    await setManualRate(db, '50.25');
    const same = await quote(source.userId, review, issued + 100);
    expect(same).toMatchObject({...seen(first), fx: first.fx, expiresAt: first.expiresAt, reason: 'unchanged'});
    const local = await quote(source.userId, {kind: 'edit', locale: 'uk', seen: seen(same), changes: {address}});
    expect(local).toMatchObject({id: first.id, shipping: {minor: '20063'}, fx: first.fx, expiresAt: first.expiresAt});
    const accepted = await quote(source.userId, {kind: 'confirm', terms: true, privacy: true, locale: 'uk', seen: seen(local)});
    expect(accepted.confirmed).toBe(true);
    const unchanged = await quote(source.userId);
    expect(unchanged).toMatchObject({...seen(accepted), confirmed: true});
    await db.cartLine.update({where: {id: source.line.id}, data: {quantity: 3}});
    const edited = await quote(source.userId, review, issued + windowMs - 1);
    expect(edited).toMatchObject({id: first.id, fx: first.fx, expiresAt: first.expiresAt, confirmed: false,
      address, subtotal: {minor: '24075'}, lines: [{quantity: 3}]});
    const abroad = await quote(source.userId, {kind: 'edit', locale: 'uk', seen: seen(edited),
      changes: {address: {...address, countryCode: 'CA', city: 'Ottawa'}}}, issued + windowMs - 1);
    expect(abroad.shipping.minor).toBe('60188');
    expect(abroad.expiresAt).toBe(first.expiresAt);
    expect((await db.productVariant.findUniqueOrThrow({where: {id: source.variant.id}})).stock).toBe(8);
    expect(await db.order.count({where: {customerId: source.customerId}})).toBe(0);
  });

  it('requires fresh review when the observed time moves before issue', async () => {
    const {userId} = await cart();
    const initial = await quote(userId);
    const edited = await quote(userId, {kind: 'edit', locale: 'uk', seen: seen(initial), changes: {address}});
    const confirmed = await quote(userId, {kind: 'confirm', terms: true, privacy: true, locale: 'uk', seen: seen(edited)});
    expect(confirmed.confirmed).toBe(true);
    const replacement = await quote(userId, review, issued - 1);
    expect(replacement.id).not.toBe(confirmed.id);
    expect(replacement).toMatchObject({reason: 'expired', confirmed: false, address,
      issuedAt: new Date(issued - 1).toISOString(), expiresAt: new Date(issued - 1 + windowMs).toISOString()});
  });

  it('renews exactly at expiry and on every currency switch, carries fields forward and requires a fresh confirmation', async () => {
    const {userId} = await cart();
    await setManualRate(db, '40');
    const initial = await quote(userId);
    const edited = await quote(userId, {kind: 'edit', locale: 'uk', seen: seen(initial), changes: {address}});
    const first = await quote(userId, {kind: 'confirm', terms: true, privacy: true, locale: 'uk', seen: seen(edited)});
    const rate = await setManualRate(db, '50');
    const replacement = await quote(userId, {kind: 'confirm', terms: true, privacy: true, locale: 'uk', seen: seen(first)}, issued + windowMs);
    expect(replacement).toMatchObject({reason: 'expired', confirmed: false, address, fx: {version: rate.version},
      subtotal: {minor: '20000'}, expiresAt: new Date(issued + 2 * windowMs).toISOString()});
    expect(replacement.id).not.toBe(first.id);
    const localeTime = issued + windowMs + 200;
    const english = await quote(userId, {kind: 'review', locale: 'en'}, localeTime);
    expect(english).toMatchObject({reason: 'localeChanged', confirmed: false, address,
      total: {currency: 'USD', minor: '900'}, lines: [{name: 'en radio'}]});
    const back = await quote(userId, review, localeTime + 1);
    expect(back.id).not.toBe(replacement.id);
    expect(await db.checkoutQuote.count({where: {id: {in: [first.id, replacement.id, english.id]}}})).toBe(0);
  });

  it('rejects confirmation of a changed base price even when rounding or a discount hides the change', async () => {
    const {userId, variant} = await cart();
    await db.variantMarkdown.create({data: {variantId: variant.id, basisPoints: 10000}});
    const initial = await quote(userId);
    const edited = await quote(userId, {kind: 'edit', locale: 'uk', seen: seen(initial), changes: {address}});
    const accepted = await quote(userId, {kind: 'confirm', terms: true, privacy: true, locale: 'uk', seen: seen(edited)});
    await db.productVariant.update({where: {id: variant.id}, data: {priceUsdCents: 201}});
    const changed = await quote(userId, {kind: 'confirm', terms: true, privacy: true, locale: 'uk', seen: seen(accepted)});
    expect(changed).toMatchObject({reason: 'priceChanged', confirmed: false, total: accepted.total,
      id: accepted.id, expiresAt: accepted.expiresAt});
    expect(changed.revision).not.toBe(accepted.revision);
    expect((await quote(userId)).confirmed).toBe(false);
    expect((await quote(userId, {kind: 'confirm', terms: true, privacy: true, locale: 'uk', seen: seen(changed)})).confirmed).toBe(true);
  });

  it('serializes simultaneous refreshes and stops two edits based on the same revision from overwriting each other', async () => {
    const {userId, customerId} = await cart();
    const [first, same] = await Promise.all([quote(userId), quote(userId)]);
    expect(seen(same)).toEqual(seen(first));
    const edit = {kind: 'edit', locale: 'uk', seen: seen(first)} as const;
    const results = await Promise.all([address, {...address, city: 'Odesa'}].map(value =>
      checkoutQuote(db, userId, {...edit, changes: {address: value}}, () => new Date(issued))));
    expect(results.map(result => result.kind).sort()).toEqual(['conflict', 'quote']);
    expect(await db.checkoutQuote.count({where: {customerId}})).toBe(1);
  });

  it('retries a serialization failure during a coupon edit and commits one quote revision', async () => {
    const {userId, customerId} = await cart();
    const locale = 'en';
    const first = await quote(userId, {kind: 'review', locale});
    const code = 'RETRY-' + randomUUID().toUpperCase();
    await db.coupon.create({data: {code, currency: 'USD', fixedMinor: 50n, maxUses: 1}});
    // In this disposable schema only, fail the first update. The sequence survives rollback.
    await db.$executeRaw`CREATE SEQUENCE fixture_quote_attempt`;
    await db.$executeRaw`CREATE FUNCTION fixture_retry_quote_edit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF nextval('fixture_quote_attempt') = 1 THEN
          RAISE EXCEPTION 'concurrent quote edit' USING ERRCODE = '40001';
        END IF;
        RETURN NEW;
      END; $$`;
    await db.$executeRaw`CREATE TRIGGER fixture_quote_conflict AFTER UPDATE OF "couponCode" ON "CheckoutQuote"
      FOR EACH ROW EXECUTE FUNCTION fixture_retry_quote_edit()`;
    try {
      const edited = await quote(userId, {kind: 'edit', locale, seen: seen(first), changes: {address, couponCode: code}});
      expect(edited).toMatchObject({id: first.id, revision: String(BigInt(first.revision) + 1n),
        couponCode: code, couponDiscount: {minor: '50'}, confirmed: false});
      expect(await db.$queryRaw`SELECT last_value FROM fixture_quote_attempt`).toEqual([{last_value: 2n}]);
      expect(await db.checkoutQuote.count({where: {customerId}})).toBe(1);
      expect(seen(await quote(userId, {kind: 'review', locale}))).toEqual(seen(edited));
    } finally {
      await db.$executeRaw`DROP TRIGGER fixture_quote_conflict ON "CheckoutQuote"`;
    }
  });

  it('restarts the quote read if a quantity edit commits while it is waiting for the cart lock', async () => {
    const {userId, line} = await cart();
    const first = await quote(userId);
    const locked = Promise.withResolvers<void>();
    const writer = db.$transaction(async tx => {
      await tx.cartLine.update({where: {id: line.id}, data: {quantity: 4}});
      locked.resolve();
      // Release the cart only once the checkout reader has taken its transaction snapshot and is waiting.
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        const [row] = await tx.$queryRaw<{waiting: boolean}[]>`SELECT EXISTS (
          SELECT FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))
        ) AS waiting`;
        if (row.waiting) return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error('The checkout reader did not request the cart lock');
    }, {timeout: 8000});
    const [, result] = await Promise.all([writer, locked.promise.then(() => quote(userId))]);
    expect(result).toMatchObject({id: first.id, expiresAt: first.expiresAt, lines: [{quantity: 4}]});
  });

  it('reconciles added and removed lines and rolls back a locale switch with an unavailable translation', async () => {
    const owner = await cart(), second = await cart();
    const first = await quote(owner.userId);
    await db.cartLine.create({data: {customerId: owner.customerId, variantId: second.variant.id, quantity: 1}});
    const two = await quote(owner.userId);
    expect(two.id).toBe(first.id);
    expect(two.lines).toHaveLength(2);
    await db.cartLine.delete({where: {id: owner.line.id}});
    const one = await quote(owner.userId);
    expect(one.lines.map(line => line.variantId)).toEqual([second.variant.id]);
    await db.productTranslation.delete({where: {productId_locale: {productId: second.productId, locale: 'en'}}});
    expect(await checkoutQuote(db, owner.userId, {kind: 'review', locale: 'en'}, () => new Date(issued)))
      .toEqual({kind: 'rejected', code: 'SKU_UNAVAILABLE'});
    expect(seen(await quote(owner.userId))).toEqual(seen(one));
    expect(await checkoutQuote(db, owner.userId, {kind: 'confirm', terms: true, privacy: true, locale: 'uk', seen: seen(one)}, () => new Date(issued)))
      .toEqual({kind: 'rejected', code: 'ADDRESS_REQUIRED'});
  });

  it('uses server prices and coupon eligibility and preserves the prior quote after an invalid edit', async () => {
    const {userId, variant} = await cart();
    const locale = 'en';
    const first = await quote(userId, {kind: 'review', locale});
    await db.coupon.create({data: {code: 'Q10', currency: 'USD', percentBps: 1000}});
    const discounted = await quote(userId, {kind: 'edit', locale, seen: seen(first), changes: {couponCode: ' q10 '}});
    expect(discounted).toMatchObject({couponCode: 'Q10', couponDiscount: {minor: '40'}, total: {minor: '360'}});
    expect(await checkoutQuote(db, userId, {kind: 'edit', locale, seen: seen(discounted), changes: {couponCode: 'MISSING'}},
      () => new Date(issued))).toEqual({kind: 'rejected', code: 'COUPON_INVALID'});
    expect(seen(await quote(userId, {kind: 'review', locale}))).toEqual(seen(discounted));
    await db.coupon.update({where: {code: 'Q10'}, data: {enabled: false}});
    const without = await quote(userId, {kind: 'review', locale});
    expect(without).toMatchObject({reason: 'couponRemoved', confirmed: false, couponCode: null, total: {minor: '400'}});
    await db.productVariant.update({where: {id: variant.id}, data: {stock: 1}});
    expect(await checkoutQuote(db, userId, {kind: 'review', locale})).toEqual({kind: 'rejected', code: 'INSUFFICIENT_STOCK'});
    await db.product.update({where: {id: variant.productId}, data: {status: 'ARCHIVED'}});
    expect(await checkoutQuote(db, userId, review)).toEqual({kind: 'rejected', code: 'SKU_UNAVAILABLE'});
  });

  it('authorizes the quote route for the current session and accepts monetary inputs only from the server', async () => {
    const owner = await cart(), other = await buyer();
    const origin = 'http://localhost:3000';
    function post(expectedUser: string, body: unknown) {
      return POST(new Request(origin + '/api/checkout/quote', {method: 'POST',
        headers: {origin, 'content-type': 'application/json', 'x-checkout-user': expectedUser},
        body: JSON.stringify(body)}));
    }
    session = {status: 'guest'};
    expect((await post(owner.userId, review)).status).toBe(401);
    session = {status: 'authenticated', user: {id: other.userId, name: 'Other'}, expiresAt: '2100-01-01T00:00:00Z'};
    expect((await post(owner.userId, review)).status).toBe(403);
    const privateQuote = await quote(owner.userId, review, (await databaseTime()).getTime());
    const conflict = await post(other.userId, {kind: 'confirm', terms: true, privacy: true, locale: 'uk', seen: seen(privateQuote)});
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({code: 'CART_CHANGED'});
    expect(await (await post(other.userId, review)).json()).toMatchObject({code: 'EMPTY_CART'});

    session = {status: 'authenticated', user: {id: owner.userId, name: 'Owner'}, expiresAt: '2100-01-01T00:00:00Z'};
    const current = await post(owner.userId, review);
    expect(current.status).toBe(200);
    const view = await current.json();
    expect(view).toMatchObject({kind: 'quote', ...seen(privateQuote), total: privateQuote.total});
    expect(Object.keys(view).sort()).toEqual(['address', 'carrier', 'confirmed', 'couponCode', 'discount', 'expiresAt',
      'id', 'issuedAt', 'kind', 'lines', 'reason', 'revision', 'shipping', 'subtotal', 'total']);
    expect(view.lines.length).toBeGreaterThan(0);
    for (const line of view.lines) {
      expect(Object.keys(line).sort()).toEqual(['image', 'name', 'net', 'quantity', 'sku', 'slug', 'variantId', 'variantLabel']);
    }
    for (const extra of [{issuedAt: new Date()}, {fxVersion: 3}, {shippingMinor: 1}, {lines: []}]) {
      const invalid = await post(owner.userId, {...review, ...extra});
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toMatchObject({code: 'VALIDATION_FAILED'});
    }
    expect(await (await post(owner.userId, review)).json()).toMatchObject(seen(privateQuote));
  });

  it('gates placement on explicit confirmation and keeps a consumed receipt when a new checkout starts', async () => {
    const source = await cart();
    const currentTime = (await databaseTime()).getTime();
    const locale = 'en';
    const start = await quote(source.userId, {kind: 'review', locale}, currentTime);
    const edit = await quote(source.userId, {kind: 'edit', locale, seen: seen(start), changes: {address, carrier: 'meest'}}, currentTime);
    const order = {...receiptData(source, {id: edit.id, revision: BigInt(edit.revision)}, randomUUID()),
      subtotalMinor: 400n, discountMinor: 0n, totalMinor: 900n};
    await expect(db.order.create({data: order})).rejects.toThrow(/QUOTE_CONFIRMATION_REQUIRED/);
    await quote(source.userId, {kind: 'confirm', terms: true, privacy: true, locale, seen: seen(edit)}, currentTime);
    const placed = await db.order.create({data: order});
    const fresh = await quote(source.userId, {kind: 'review', locale}, currentTime + 10);
    expect(fresh.id).not.toBe(edit.id);
    expect(fresh).toMatchObject({reason: 'issued', confirmed: false, address: null, carrier: 'nova-poshta'});
    const {readOrderSuccess} = await import('@/server/checkout/success');
    expect(await readOrderSuccess(db, source.userId, placed.id, 'uk')).toMatchObject({carrier: 'meest'});
    expect(await db.order.findUnique({where: {id: placed.id}})).toMatchObject({quoteId: edit.id, totalMinor: 900n});
  });
});
