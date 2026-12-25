import 'server-only';
import type {StoreLocale} from '@/i18n/routing';
import {countries} from '@/lib/countries';

// Browser and Node locale data can disagree on both the label and its sort position.
export function countryNames(locale: StoreLocale) {
  const names = new Intl.DisplayNames(locale, {type: 'region'});
  const collator = new Intl.Collator(locale);
  return Object.fromEntries(countries.map(code => [code, names.of(code) ?? code] as const)
    .sort((a, b) => collator.compare(a[1], b[1])));
}
