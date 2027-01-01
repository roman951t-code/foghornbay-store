import type {Currency, StoreLocale} from '@/generated/prisma/client';

// JSON carries decimal strings so amounts above Number.MAX_SAFE_INTEGER survive a round trip.
export type Money = Readonly<{currency: Currency; minor: string}>;
const maxMinor = 9_223_372_036_854_775_807n;
const rateScale = 100_000_000n;

function checkCurrency(value: Currency) {
  if (value !== 'USD' && value !== 'UAH') throw new RangeError('Unsupported currency.');
}

export function currencyForLocale(locale: StoreLocale): Currency {
  if (locale === 'uk') return 'UAH';
  if (locale === 'en') return 'USD';
  throw new RangeError('Unsupported locale.');
}

export function fitsMinorUnits(amount: bigint) {
  return amount >= 0n && amount <= maxMinor;
}

export function money(currency: Currency, amount: bigint): Money {
  checkCurrency(currency);
  if (typeof amount !== 'bigint' || !fitsMinorUnits(amount)) throw new RangeError('Amount outside PostgreSQL BIGINT range.');
  return {currency, minor: amount.toString()};
}

export function minorUnits(value: Money): bigint {
  checkCurrency(value.currency);
  if (typeof value.minor !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(value.minor)) throw new RangeError('Invalid minor-unit amount.');
  const amount = BigInt(value.minor);
  if (amount > maxMinor) throw new RangeError('Amount outside PostgreSQL BIGINT range.');
  return amount;
}

export function parseUsdToUah(text: string) {
  if (typeof text !== 'string' || !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,8})?$/.test(text)) {
    throw new RangeError('Expected a positive USD-to-UAH decimal with up to 12 integer and 8 fractional digits.');
  }
  const [whole, fraction = ''] = text.split('.');
  const decimals = fraction.padEnd(8, '0');
  const units = BigInt(whole) * rateScale + BigInt(decimals);
  if (units === 0n) throw new RangeError('The USD-to-UAH rate must be positive.');
  return {units, decimal: whole + '.' + decimals};
}

// All callers pass nonnegative numerators and positive denominators.
export function roundHalfUp(numerator: bigint, denominator: bigint) {
  return (numerator + denominator / 2n) / denominator;
}

// Leave the result wide until the caller applies any merchandise cap before persistence.
export function convertedMinor(value: Money, target: Currency, rate: ReturnType<typeof parseUsdToUah> | null): bigint {
  const source = minorUnits(value);
  checkCurrency(target);
  if (value.currency === target) return source;
  if (!rate) throw new Error('FX_RATE_MISSING');
  return value.currency === 'USD'
    ? roundHalfUp(source * rate.units, rateScale)
    : roundHalfUp(source * rateScale, rate.units);
}
