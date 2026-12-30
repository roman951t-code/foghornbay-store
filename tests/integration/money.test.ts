import {describe, expect, it} from 'vitest';
import {calculateBasket, type CouponTerms} from '@/lib/pricing/basket';
import {convertedMinor, currencyForLocale, minorUnits, money, parseUsdToUah} from '@/lib/pricing/money';

const usd = (value: bigint) => money('USD', value);
const uah = (value: bigint) => money('UAH', value);
const sku = {variantId: 'radio', baseUnitUsdCents: 1, quantity: 3};
const basket = {currency: 'USD' as const, usdToUah: '40', lines: [sku], shipping: usd(0n)};
const tenPercent: CouponTerms = {code: 'TEN', discount: {kind: 'percent', basisPoints: 1000}, minimumSubtotal: usd(0n)};

describe('exact money and FX', () => {
  it('applies the quantity offer per SKU only without a markdown', () => {
    const line = {...sku, baseUnitUsdCents: 1000, quantityOffer: true};
    const total = (quantity: number) => calculateBasket({...basket, lines: [{...line, quantity}]});
    expect(total(1).total).toEqual(usd(1000n));
    expect(total(2).total).toEqual(usd(1800n));
    expect(total(3).total).toEqual(usd(2700n));
    expect(calculateBasket({...basket, lines: [{...line, quantity: 2, baseUnitUsdCents: 10355}]}).total)
      .toEqual(usd(18638n));
    expect(calculateBasket({...basket, lines: [{...line, quantity: 1}, {...line, variantId: 'other', quantity: 1}]}).total)
      .toEqual(usd(2000n));
  });

  it('keeps the ordinary markdown at any quantity and applies the coupon afterwards', () => {
    const screen = {...sku, baseUnitUsdCents: 37900, markdownBps: 500, quantityOffer: true};
    for (const quantity of [1, 2, 3]) {
      const total = calculateBasket({...basket, currency: 'UAH', lines: [{...screen, quantity}], shipping: uah(0n)});
      expect(total.total).toEqual(uah(1440200n * BigInt(quantity)));
    }
    const line = {...sku, baseUnitUsdCents: 1000, markdownBps: 1500, quantityOffer: true};
    expect(calculateBasket({...basket, currency: 'UAH', lines: [line], coupon: tenPercent, shipping: uah(200n)}))
      .toMatchObject({lineDiscount: uah(18000n), couponDiscount: uah(10200n), total: uah(92000n)});
  });

  it('preserves all eight rate decimals and rejects values PostgreSQL would otherwise round', () => {
    expect(parseUsdToUah('0.00000001')).toEqual({units: 1n, decimal: '0.00000001'});
    expect(parseUsdToUah('40.12')).toEqual({units: 4012000000n, decimal: '40.12000000'});
    expect(parseUsdToUah('999999999999.99999999').units).toBe(99999999999999999999n);
    for (const invalid of ['0', '0.00000000', '-1', '1e2', '1.', '.4', '40,1', ' 1', '1.000000001', '1000000000000', 'Infinity', 'NaN']) {
      expect(() => parseUsdToUah(invalid)).toThrow();
    }
  });

  it('rounds each converted unit half up before quantity, including an eighth-decimal boundary', () => {
    for (const [rate, minor] of [['1.49999999', 1n], ['1.50000000', 2n], ['1.50000001', 2n], ['0.00000001', 0n]] as const) {
      const result = calculateBasket({...basket, currency: 'UAH', usdToUah: rate, shipping: uah(0n)});
      expect(result.lines[0]).toMatchObject({baseUnit: usd(1n), unitPrice: uah(minor), gross: uah(3n * minor)});
      expect(result.total).toEqual(uah(3n * minor));
    }
    expect(currencyForLocale('uk')).toBe('UAH');
    expect(currencyForLocale('en')).toBe('USD');
  });

  it('keeps integers above safe Number precision exact and enforces the BIGINT persistence limits', () => {
    const max = 9223372036854775807n;
    expect(minorUnits(JSON.parse(JSON.stringify(usd(max))))).toBe(max);
    expect(convertedMinor(usd(9007199254740993n), 'UAH', parseUsdToUah('1.00000001'))).toBe(9007199344812986n);
    expect(() => usd(max + 1n)).toThrow();
    expect(() => minorUnits({currency: 'USD', minor: '9223372036854775808'})).toThrow();
    for (const minor of ['1.5', '-1', '01', '', '1e3']) expect(() => minorUnits({currency: 'USD', minor})).toThrow();
    const large = {variantId: 'large', quantity: 2_147_483_647, baseUnitUsdCents: 2_147_483_647};
    expect(calculateBasket({...basket, lines: [large]}).total).toEqual(usd(4611686014132420609n));
    expect(() => calculateBasket({...basket, lines: [large], shipping: usd(max)})).toThrow(/BIGINT/);
    expect(() => calculateBasket({...basket, currency: 'UAH', usdToUah: '999999999999.99999999',
      shipping: uah(0n), lines: [large]})).toThrow(/BIGINT/);
  });
});

describe('basket discount rules', () => {
  it('applies a markdown to each extended line and a single coupon to the remainder before shipping', () => {
    const result = calculateBasket({...basket, lines: [
      {...sku, baseUnitUsdCents: 199, markdownBps: 1250}, {variantId: 'cable', quantity: 1, baseUnitUsdCents: 100}
    ], shipping: usd(80n), coupon: tenPercent});
    expect(result.lines[0]).toMatchObject({gross: usd(597n), discount: usd(75n), net: usd(522n)});
    expect(result).toMatchObject({subtotal: usd(697n), lineDiscount: usd(75n), couponCode: 'TEN',
      couponDiscount: usd(62n), discount: usd(137n), shipping: usd(80n), total: usd(640n)});
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  it('rounds ties at the line and basket scopes and never discounts shipping', () => {
    const lines = [{...sku, quantity: 1, markdownBps: 5000}, {...sku, variantId: 'case', quantity: 1}];
    const half: CouponTerms = {...tenPercent, discount: {kind: 'percent', basisPoints: 5000}};
    const result = calculateBasket({...basket, lines, coupon: half, shipping: usd(9n)});
    expect(result).toMatchObject({subtotal: usd(2n), lineDiscount: usd(1n), couponDiscount: usd(1n), total: usd(9n)});
    const both = lines.map(line => ({...line, markdownBps: 0}));
    expect(calculateBasket({...basket, lines: both, coupon: half}).couponDiscount).toEqual(usd(1n));
  });

  it('uses the same FX snapshot for fixed discounts, thresholds and caps in both directions', () => {
    const fixed: CouponTerms = {code: 'FIXED', discount: {kind: 'fixed', amount: uah(7n)}, minimumSubtotal: uah(5n), maximumDiscount: uah(3n)};
    // At two UAH per USD, the minimum rounds to 3 cents, the discount to 4 and the cap to 2.
    expect(calculateBasket({...basket, usdToUah: '2', coupon: fixed}).couponDiscount).toEqual(usd(2n));
    expect(() => calculateBasket({...basket, usdToUah: '2', lines: [{...sku, quantity: 2}], shipping: usd(10n), coupon: fixed})).toThrow('COUPON_INVALID');
    const forward: CouponTerms = {code: 'USD', discount: {kind: 'fixed', amount: usd(1n)}, minimumSubtotal: usd(0n)};
    expect(calculateBasket({...basket, currency: 'UAH', usdToUah: '1.5', shipping: uah(0n), coupon: forward}).couponDiscount).toEqual(uah(2n));
  });

  it('checks the minimum after markdowns and caps discounts at remaining merchandise', () => {
    const lines = [{...sku, baseUnitUsdCents: 100, markdownBps: 2500}];
    const coupon: CouponTerms = {code: 'LARGE', discount: {kind: 'fixed', amount: usd(999n)}, minimumSubtotal: usd(225n)};
    expect(calculateBasket({...basket, lines, coupon, shipping: usd(9n)})).toMatchObject({discount: usd(300n), total: usd(9n)});
    expect(() => calculateBasket({...basket, lines, coupon: {...coupon, minimumSubtotal: usd(226n)}})).toThrow('COUPON_INVALID');
    expect(calculateBasket({...basket, lines: []})).toMatchObject({lines: [], couponCode: null, total: usd(0n)});
    expect(calculateBasket({...basket, lines: [{...sku, baseUnitUsdCents: 0}]}).total).toEqual(usd(0n));
  });

  it('declines a coupon with zero saving so a limited use is available for another purchase', () => {
    expect(() => calculateBasket({...basket, coupon: tenPercent})).toThrow('COUPON_INVALID');
    const fixed: CouponTerms = {code: 'ONE', discount: {kind: 'fixed', amount: uah(1n)}, minimumSubtotal: uah(0n)};
    expect(() => calculateBasket({...basket, coupon: fixed})).toThrow('COUPON_INVALID');
    expect(() => calculateBasket({...basket, lines: [{...sku, markdownBps: 10000}], coupon: fixed})).toThrow('COUPON_INVALID');
  });

  it('rejects duplicate or invalid lines, mixed shipping currency and invalid discount definitions', () => {
    expect(() => calculateBasket({...basket, lines: [sku, sku]})).toThrow();
    for (const quantity of [0, -1, 0.5, 2 ** 31]) expect(() => calculateBasket({...basket, lines: [{...sku, quantity}]})).toThrow();
    for (const baseUnitUsdCents of [-1, 1.5, 2 ** 31]) expect(() => calculateBasket({...basket, lines: [{...sku, baseUnitUsdCents}]})).toThrow();
    for (const markdownBps of [-1, 10001, 1.5]) expect(() => calculateBasket({...basket, lines: [{...sku, markdownBps}]})).toThrow();
    expect(() => calculateBasket({...basket, shipping: uah(0n)})).toThrow();
    const invalid: CouponTerms[] = [
      {...tenPercent, discount: {kind: 'percent', basisPoints: 0}}, {...tenPercent, discount: {kind: 'percent', basisPoints: 10001}},
      {...tenPercent, discount: {kind: 'fixed', amount: usd(0n)}}, {...tenPercent, discount: {kind: 'fixed', amount: uah(20n)}},
      {...tenPercent, maximumDiscount: usd(0n)}, {...tenPercent, maximumDiscount: uah(1n)}
    ];
    for (const coupon of invalid) expect(() => calculateBasket({...basket, coupon})).toThrow();
  });
});
