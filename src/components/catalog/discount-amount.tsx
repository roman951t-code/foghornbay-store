import {formatMoney} from '@/i18n/format';
import type {StoreLocale} from '@/i18n/routing';
import type {Money} from '@/lib/pricing/money';

export function DiscountAmount({locale, amount}: {locale: StoreLocale; amount: Money}) {
  const value = formatMoney(locale, amount);
  return amount.minor === '0' ? value : <span className="card-saving">−{value}</span>;
}
