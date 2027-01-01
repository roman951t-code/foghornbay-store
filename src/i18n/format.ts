import {minorUnits, type Money} from '@/lib/pricing/money';
import type {StoreLocale} from './routing';
import ukCurrency from './currency.uk.json';

export const storeTimeZone = 'Europe/Kyiv';

function localeFormats(locale: string) {
  return {
    USD: new Intl.NumberFormat(locale, {style: 'currency', currency: 'USD'}),
    UAH: new Intl.NumberFormat(locale, {style: 'currency', currency: 'UAH'}),
    date: new Intl.DateTimeFormat(locale, {dateStyle: 'long', timeZone: storeTimeZone})
  };
}

const formats = {uk: localeFormats('uk-UA'), en: localeFormats('en-US')};

export function formatMoney(locale: StoreLocale, amount: Money, options?: {hideZeroFraction: boolean}) {
  const minor = minorUnits(amount);
  // Keep the whole amount as bigint so even the largest receipt retains its last cent.
  const fraction = (minor % 100n).toString().padStart(2, '0');
  const showFraction = fraction !== '00' || !options?.hideZeroFraction;
  return formats[locale][amount.currency].formatToParts(minor / 100n)
    .filter(part => showFraction || (part.type !== 'decimal' && part.type !== 'fraction'))
    .map(part => {
      // Node and browser locale data differ on the UAH symbol. The local abbreviation fits Open Sans.
      if (part.type === 'currency' && locale === 'uk' && amount.currency === 'UAH') return ukCurrency.UAH;
      return part.type === 'fraction' ? fraction : part.value;
    }).join('');
}

export function formatProductSaving(locale: StoreLocale, regular: Money | null, price: Money | null) {
  if (!regular || !price || regular.currency !== price.currency) return null;
  const saving = minorUnits(regular) - minorUnits(price);
  return saving > 0n ? formatMoney(locale, {currency: price.currency, minor: String(saving)}, {hideZeroFraction: true}) : null;
}

export function formatStoreDate(locale: StoreLocale, instant: Date) {
  return formats[locale].date.format(instant);
}
