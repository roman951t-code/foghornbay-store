import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import type {Prisma} from '@/generated/prisma/client';
import {minorUnits, money} from '@/lib/pricing/money';
import {readExchangeRate, setManualRate} from '@/server/pricing/exchange-rates';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import uk from '../fixtures/catalog.uk.json';
import {basket, buyer, db, itemData, openQuote, receiptData, setupCommerce, teardownCommerce} from './commerce-fixture';
import {temporaryDatabase} from './temporary-database';

vi.mock('server-only', () => ({}));
const {priceBasket} = await import('@/server/pricing/price-basket');
beforeAll(setupCommerce, 30000);
afterAll(teardownCommerce);

async function englishProduct() {
  const source = await basket();
  await db.productTranslation.create({data: {productId: source.productId, locale: 'en', name: 'Radio', description: 'Portable radio.'}});
  return source;
}

describe('versioned manual exchange rates', () => {
  it('requires an explicit first rate and never substitutes the latest version for a missing lock', async () => {
    const storage = temporaryDatabase(assertLocalDatabase(process.env.DATABASE_URL, 'test'));
    try {
      await storage.migrate();
      expect(await readExchangeRate(storage.db)).toBeNull();
      for (const locale of ['en', 'uk'] as const) {
        await expect(priceBasket(storage.db, {locale, lines: []})).rejects.toThrow('FX_RATE_MISSING');
      }
      const fx = await setManualRate(storage.db, '0.00000001');
      expect(fx.usdToUah).toBe('0.00000001');
      await expect(priceBasket(storage.db, {locale: 'en', lines: [], fxVersion: fx.version + 1})).rejects.toThrow('FX_RATE_MISSING');
      await expect(readExchangeRate(storage.db, 0)).rejects.toThrow(/version/i);
      await expect(setManualRate(storage.db, '1.000000009')).rejects.toThrow();
      expect(await storage.db.exchangeRate.count()).toBe(1);
    } finally {
      await storage.close();
    }
  });

  it('serializes competing setters, preserves prior versions and makes a repeated rate a no-op', async () => {
    const before = await db.exchangeRate.count();
    const versions = await Promise.all(['41.25', '41.25000000', '41.2500'].map(rate => setManualRate(db, rate)));
    expect(versions).toEqual([versions[0], versions[0], versions[0]]);
    const distinct = await Promise.all(['42.125', '42.12345678'].map(rate => setManualRate(db, rate)));
    expect(new Set(distinct.map(rate => rate.version)).size).toBe(2);
    expect((await readExchangeRate(db))?.version).toBe(Math.max(...distinct.map(rate => rate.version)));
    expect(await readExchangeRate(db, versions[0].version)).toEqual(versions[0]);
    expect(await db.exchangeRate.count()).toBe(before + 3);
    const previousValue = await setManualRate(db, '41.25');
    expect(previousValue.version).toBeGreaterThan(Math.max(...distinct.map(rate => rate.version)));
    await expect(db.exchangeRate.update({where: {version: versions[0].version}, data: {usdToUah: '40'}})).rejects.toThrow();
    await expect(db.exchangeRate.delete({where: {version: versions[0].version}})).rejects.toThrow();
  });

  it('refuses unsupported CLI targets, nonlocal URLs and invalid rates without echoing connection details', () => {
    const url = 'postgresql://example:fixture-marker@invalid.example/catalog';
    const env: NodeJS.ProcessEnv = {NODE_ENV: 'test', DATABASE_URL: url, TEST_DATABASE_URL: url};
    for (const [args, message] of [
      [['show', 'production'], 'Usage:'], [['set', '40', 'dev', 'extra'], 'Usage:'], [['set'], 'Usage:'],
      [['show', 'dev'], 'isolated local dev'], [['set', '40', 'performance'], 'isolated local test'], [['set', '0', 'test'], 'must be positive']
    ] as const) {
      const result = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/fx.ts', ...args], {env, encoding: 'utf8'});
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
      expect(result.stderr).not.toContain('fixture-marker');
    }
  });
});

describe('server basket pricing', () => {
  it('loads current published SKUs in the requested language and honors a pinned rate', async () => {
    const source = await englishProduct();
    const {id: variantId} = source.variant;
    const lines = [{variantId: variantId.toUpperCase(), quantity: 2}];
    const fx = await setManualRate(db, '1.50000000');
    await db.productVariant.update({where: {id: variantId}, data: {priceUsdCents: 1}});
    expect(await priceBasket(db, {locale: 'en', lines})).toMatchObject({currency: 'USD', fx, total: money('USD', 2n)});
    await expect(priceBasket(db, {locale: 'uk', lines})).rejects.toThrow('SKU_UNAVAILABLE');
    await db.productTranslation.create({data: {productId: source.productId, locale: 'uk', name: uk.product, description: uk.description}});
    await setManualRate(db, '2.5');
    const locked = await priceBasket(db, {locale: 'uk', lines, fxVersion: fx.version});
    expect(locked).toMatchObject({fx, lines: [{variantId, unitPrice: money('UAH', 2n)}], total: money('UAH', 4n)});
    expect((await priceBasket(db, {locale: 'uk', lines})).total).toEqual(money('UAH', 6n));
    await expect(priceBasket(db, {locale: 'uk', lines: [...lines, {variantId, quantity: 1}]})).rejects.toThrow(/one line/);
    await expect(priceBasket(db, {locale: 'uk', lines: [{variantId: 'malformed', quantity: 1}]})).rejects.toThrow(/SKU ID/);
    await expect(priceBasket(db, {locale: 'uk', lines: [{variantId, quantity: 0}]})).rejects.toThrow(/quantity/);
    await expect(priceBasket(db, {locale: 'uk', lines: [{variantId: randomUUID(), quantity: 1}]})).rejects.toThrow('SKU_UNAVAILABLE');
    await db.product.update({where: {id: source.productId}, data: {status: 'ARCHIVED'}});
    await expect(priceBasket(db, {locale: 'en', lines})).rejects.toThrow('SKU_UNAVAILABLE');
  });

  it('checks coupon activity, time boundaries and guest eligibility on the server', async () => {
    const source = await englishProduct();
    const base = {locale: 'en' as const, lines: [{variantId: source.variant.id, quantity: 1}]};
    const start = new Date('2030-06-01T12:00:00Z');
    const end = new Date('2030-06-02T12:00:00Z');
    await db.coupon.create({data: {code: 'WINDOW', currency: 'USD', percentBps: 1500, startsAt: start, endsAt: end}});
    for (const couponCode of ['unknown', ' ', '*', 'A B', 'x'.repeat(65)]) {
      await expect(priceBasket(db, {...base, couponCode, at: start})).rejects.toThrow('COUPON_INVALID');
    }
    const request = {...base, couponCode: ' window '};
    for (const at of [new Date(start.getTime() - 1), end]) {
      await expect(priceBasket(db, {...request, at})).rejects.toThrow('COUPON_INVALID');
    }
    const priced = await priceBasket(db, {...request, at: start});
    expect(priced).toMatchObject({couponCode: 'WINDOW', couponDiscount: money('USD', 30n)});
    expect(await priceBasket(db, {...request, at: new Date(end.getTime() - 1)})).toEqual(priced);
    await db.coupon.update({where: {code: 'WINDOW'}, data: {maxUsesPerCustomer: 1}});
    await expect(priceBasket(db, {...request, at: start})).rejects.toThrow('COUPON_INVALID');
    expect(await priceBasket(db, {...request, at: start, customerId: source.customerId})).toEqual(priced);
    await db.coupon.update({where: {code: 'WINDOW'}, data: {enabled: false}});
    await expect(priceBasket(db, {...request, at: start, customerId: source.customerId})).rejects.toThrow('COUPON_INVALID');
  });

  it('matches PostgreSQL receipt arithmetic, counts only placed orders and preserves original money after repricing', async () => {
    const source = await englishProduct();
    const other = await buyer();
    const variantId = source.variant.id;
    const fx = await setManualRate(db, '2.5');
    await db.productTranslation.create({data: {productId: source.productId, locale: 'uk', name: uk.product, description: uk.description}});
    await db.productVariant.update({where: {id: variantId}, data: {priceUsdCents: 199, markdown: {create: {basisPoints: 1250}}}});
    const code = 'RECEIPT';
    await db.coupon.create({data: {code, currency: 'USD', fixedMinor: 5n, maxUses: 2, maxUsesPerCustomer: 1}});
    const request = {locale: 'uk' as const, lines: [{variantId, quantity: source.line.quantity}],
      customerId: source.customerId, couponCode: code, shipping: money('UAH', 75n), fxVersion: fx.version};
    const priced = await priceBasket(db, request);
    const [line] = priced.lines;
    expect(priced).toMatchObject({subtotal: money('UAH', 996n), lineDiscount: money('UAH', 125n),
      couponDiscount: money('UAH', 13n), discount: money('UAH', 138n), total: money('UAH', 933n)});
    const quote = await openQuote(source, {locale: priced.locale, currency: priced.currency, fxVersion: priced.fx.version,
      shippingMinor: minorUnits(priced.shipping), couponCode: priced.couponCode, couponDiscountMinor: minorUnits(priced.couponDiscount)});
    await db.checkoutItem.create({data: {...itemData(source, quote.id), baseUnitUsdCents: Number(line.baseUnit.minor),
      unitPriceMinor: minorUnits(line.unitPrice), discountMinor: minorUnits(line.discount)}});
    expect(await priceBasket(db, request)).toEqual(priced);
    const confirmed = await db.checkoutQuote.findUniqueOrThrow({where: {id: quote.id}});
    const totals = {subtotalMinor: minorUnits(priced.subtotal), discountMinor: minorUnits(priced.discount), totalMinor: minorUnits(priced.total)};
    await expect(db.order.create({data: {...receiptData(source, confirmed), ...totals, totalMinor: totals.totalMinor + 1n}})).rejects.toThrow(/reconcile/);
    const order = await db.order.create({data: {...receiptData(source, confirmed), ...totals}});
    await expect(priceBasket(db, request)).rejects.toThrow('COUPON_INVALID');
    expect(await priceBasket(db, {...request, customerId: other.customerId})).toEqual(priced);
    await db.coupon.update({where: {code}, data: {maxUses: 1}});
    await expect(priceBasket(db, {...request, customerId: other.customerId})).rejects.toThrow('COUPON_INVALID');

    await setManualRate(db, '3');
    await db.productVariant.update({where: {id: variantId}, data: {priceUsdCents: 501, markdown: {delete: true}}});
    await db.coupon.delete({where: {code}});
    expect((await priceBasket(db, {locale: 'en', lines: request.lines})).total).toEqual(money('USD', 1002n));
    const receipt = await db.order.findUniqueOrThrow({where: {id: order.id}, include: {items: true, quote: {include: {fxRate: true}}}});
    expect(receipt).toMatchObject({...totals, quote: {currency: 'UAH', fxVersion: fx.version, couponCode: code, couponDiscountMinor: 13n},
      items: [{baseUnitUsdCents: 199, unitPriceMinor: 498n, discountMinor: 125n, quantity: 2}]});
    expect(receipt.quote.fxRate.usdToUah.toFixed(8)).toBe(fx.usdToUah);
    expect(receipt.quote.fxRate.recordedAt.toISOString()).toBe(fx.recordedAt);
  });

  it('excludes zero-saving historical uses and counts redemptions on subsequently cancelled orders', async () => {
    const source = await englishProduct();
    const code = 'HISTORY';
    const request = {locale: 'en' as const, lines: [{variantId: source.variant.id, quantity: 2}], couponCode: code};
    await db.coupon.create({data: {code, currency: 'USD', percentBps: 1000, maxUses: 1}});
    for (const saving of [0n, 100n]) {
      const quote = await openQuote(source, {couponCode: code, couponDiscountMinor: saving});
      await db.checkoutItem.create({data: itemData(source, quote.id)});
      const confirmed = await db.checkoutQuote.findUniqueOrThrow({where: {id: quote.id}});
      const order = await db.order.create({data: {...receiptData(source, confirmed),
        discountMinor: 50n + saving, totalMinor: 16075n - saving}});
      await db.order.update({where: {id: order.id}, data: {status: 'CANCELLED'}});
      if (saving === 0n) expect((await priceBasket(db, request)).couponDiscount).toEqual(money('USD', 40n));
    }
    await expect(priceBasket(db, request)).rejects.toThrow('COUPON_INVALID');
  });

  it('enforces monetary, window and usage constraints in PostgreSQL even for direct writes', async () => {
    const source = await basket();
    for (const basisPoints of [0, -1, 10001]) {
      await expect(db.variantMarkdown.create({data: {variantId: source.variant.id, basisPoints}})).rejects.toThrow();
    }
    const base = {code: 'INVALID', currency: 'USD' as const, fixedMinor: 1n};
    const invalid: Prisma.CouponCreateInput[] = [
      {...base, code: 'mixedCase'}, {...base, code: 'SP ACE'}, {...base, fixedMinor: null}, {...base, fixedMinor: 0n},
      {...base, percentBps: 1}, {...base, fixedMinor: null, percentBps: 10001}, {...base, fixedMinor: null, percentBps: 0},
      {...base, minimumSubtotalMinor: -1n}, {...base, maxDiscountMinor: 0n}, {...base, maxUses: 0}, {...base, maxUsesPerCustomer: 0},
      {...base, startsAt: new Date(1), endsAt: new Date(1)}
    ];
    for (const data of invalid) await expect(db.coupon.create({data})).rejects.toThrow();
  });
});
