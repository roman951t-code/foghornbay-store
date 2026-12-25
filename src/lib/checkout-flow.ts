import type {StoreLocale} from '@/i18n/routing';
import {withCheckoutDeadline} from './checkout-deadline';
import type {CheckoutQuoteRequest} from './checkout-quote';
import {storeCheckout, type Fields, type Pending} from './checkout-session';
import type {QuoteView as Quote} from './checkout-view';
import type {OrderRequest} from './place-order';

type Reference = Pick<Quote, 'id' | 'revision'>;
type Review = Pick<Quote, 'address' | 'carrier' | 'couponCode'>;

export class CheckoutError extends Error {
  constructor(readonly code: string, message: string, readonly status: number, readonly notPlaced: boolean) { super(message); }
}

export function addressFrom(fields: Fields) {
  return {countryCode: fields.countryCode, city: fields.city.trim(), addressLine1: fields.addressLine1.trim(),
    addressLine2: fields.addressLine2.trim() || undefined, region: fields.region.trim() || undefined, postalCode: fields.postalCode.trim() || undefined};
}

export function sameAddress(fields: Fields, address: Quote['address']) {
  return !!address && Object.entries(addressFrom(fields)).every(([key, value]) => address[key as keyof typeof address] === value);
}

export function seen(quote: Quote) { return {id: quote.id, revision: quote.revision}; }

export function sameQuote(previous: Reference | undefined, next: Reference) {
  return previous?.id === next.id && previous.revision === next.revision;
}

// The button and the submit handler must agree, including after reload with an empty cart.
export function checkoutStep(fields: Fields, quote: Review | null, coupon: string, saved: boolean, pending: Pending | null) {
  if (pending) return 'retry';
  if (!quote) return 'refresh';
  if (!saved) return 'blocked';
  if (!sameAddress(fields, quote.address) || (fields.carrier && fields.carrier !== quote.carrier) ||
    coupon.trim().toUpperCase() !== (quote.couponCode ?? '')) return 'review';
  return fields.terms && fields.privacy ? 'place' : 'consent';
}

export function prepareAttempt(owner: string, fields: Fields, body: OrderRequest) {
  const attempt = {key: crypto.randomUUID(), body};
  return storeCheckout(owner, fields, attempt, true) ? attempt : null;
}

export function checkoutRequest(lifetime: AbortSignal, owner: string, locale: StoreLocale,
  path: '/api/checkout/quote', body: CheckoutQuoteRequest): Promise<Quote>;
export function checkoutRequest(lifetime: AbortSignal, owner: string, locale: StoreLocale,
  path: '/api/checkout', body: OrderRequest, key: string): Promise<unknown>;
export function checkoutRequest(lifetime: AbortSignal, owner: string, locale: StoreLocale,
  path: string, body: CheckoutQuoteRequest | OrderRequest, key?: string): Promise<unknown> {
  return withCheckoutDeadline(lifetime, async signal => {
    const response = await fetch(path, {method: 'POST', cache: 'no-store', signal,
      headers: {'Content-Type': 'application/json', 'X-Store-Locale': locale, 'X-Checkout-User': owner,
        ...(key && {'Idempotency-Key': key})}, body: JSON.stringify(body)});
    // A platform refusal can be plain text. Preserve the pending attempt and its original key.
    if (response.status === 429 && !response.headers.get('content-type')?.includes('application/json')) {
      throw new CheckoutError('RATE_LIMITED', '', response.status, false);
    }
    const result = await response.json();
    if (!response.ok) throw new CheckoutError(result.code, result.message, response.status,
      response.status === 409 && response.headers.get('X-Checkout-Outcome') === 'not-placed');
    return result;
  });
}
