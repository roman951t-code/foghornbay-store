import {describe, expect, it} from 'vitest';
import {formatMoney, formatProductSaving, formatStoreDate} from '@/i18n/format';
import {money} from '@/lib/pricing/money';
import ukCurrency from '@/i18n/currency.uk.json';

const locales = [['uk', 'uk-UA'], ['en', 'en-US']] as const;
const currencies = ['UAH', 'USD'] as const;

describe.each(locales)('%s storefront formatting', (locale, tag) => {
  it.each(currencies)('keeps the currency and exact minor units of a %s receipt', currency => {
    const expected = (value: `${number}` | number, whole = false) => {
      const options = whole ? {maximumFractionDigits: 0} : {};
      const formatter = new Intl.NumberFormat(tag, {style: 'currency', currency, ...options});
      if (locale !== 'uk' || currency !== 'UAH') return formatter.format(value);
      return new Intl.NumberFormat(tag, {minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2})
        .format(value) + '\u00a0' + ukCurrency.UAH;
    };
    for (const [minor, decimal] of [[0n, '0.00'], [1n, '0.01'], [123456n, '1234.56'],
      [9_223_372_036_854_775_807n, '92233720368547758.07']] as const) {
      expect(formatMoney(locale, money(currency, minor))).toBe(expected(decimal));
    }
    expect(formatMoney(locale, money(currency, 4700n), {hideZeroFraction: true})).toBe(expected(47, true));
    expect(formatMoney(locale, money(currency, 4701n), {hideZeroFraction: true})).toBe(expected('47.01'));
    expect(() => formatMoney(locale, {currency, minor: '01'})).toThrow(RangeError);
  });

  it('formats the exact saving on a marked-down SKU in the listing currency', () => {
    const regular = money('USD', 9_223_372_036_854_775_807n);
    const sale = money('USD', 9_223_372_036_854_775_706n);
    expect(formatProductSaving(locale, regular, sale)).toBe(formatMoney(locale, money('USD', 101n)));
    expect(formatProductSaving(locale, regular, regular)).toBeNull();
    expect(formatProductSaving(locale, null, sale)).toBeNull();
    expect(formatProductSaving(locale, regular, money('UAH', 100n))).toBeNull();
  });

  it('uses the Kyiv calendar day at midnight in winter and summer', () => {
    const calendar = new Intl.DateTimeFormat(tag, {dateStyle: 'long', timeZone: 'UTC'});
    for (const [instant, day] of [
      ['2026-01-15T21:59:59Z', '2026-01-15'], ['2026-01-15T22:00:00Z', '2026-01-16'],
      ['2026-07-15T20:59:59Z', '2026-07-15'], ['2026-07-15T21:00:00Z', '2026-07-16']
    ]) {
      expect(formatStoreDate(locale, new Date(instant))).toBe(calendar.format(new Date(day + 'T12:00:00Z')));
    }
    expect(() => formatStoreDate(locale, new Date(NaN))).toThrow(RangeError);
  });
});
