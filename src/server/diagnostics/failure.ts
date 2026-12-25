import 'server-only';
import type {Instrumentation} from 'next';

export type Kind = Parameters<Instrumentation.onRequestError>[2]['routeType'];
const codes = {route: 'ROUTE_FAILED', render: 'RENDER_FAILED', action: 'ACTION_FAILED', proxy: 'PROXY_FAILED'};
const templates = new Set([
  '/[locale]', '/[locale]/[slug]', '/[locale]/catalog', '/[locale]/c/[...segments]', '/[locale]/p/[slug]',
  '/[locale]/cart', '/[locale]/checkout', '/[locale]/checkout/success/[orderId]', '/[locale]/wishlist',
  '/[locale]/cabinet', '/[locale]/cabinet/orders/[[...order]]', '/[locale]/cabinet/feedback',
  '/[locale]/cabinet/reviewed', '/[locale]/cabinet/sessions', '/[locale]/demo',
  '/api/account/home', '/api/catalog/search', '/api/catalog/tree', '/api/live', '/api/health',
  '/api/auth/[...all]', '/api/checkout', '/api/checkout/quote'
]);
const expected = new Set([
  'Session changed', 'Cart session changed', 'Wishlist session changed', 'Account session changed',
  'Session temporarily unavailable', 'Verify the account email first', 'Address list changed',
  'UNAUTHENTICATED', 'FORBIDDEN', 'VALIDATION_FAILED', 'RATE_LIMITED', 'CART_CHANGED', 'OUT_OF_STOCK',
  'INSUFFICIENT_STOCK', 'SKU_UNAVAILABLE', 'PRICE_CHANGED', 'QUOTE_EXPIRED', 'COUPON_INVALID',
  'IDEMPOTENCY_CONFLICT', 'QUOTE_USED', 'QUOTE_CONFIRMATION_REQUIRED', 'ADDRESS_REQUIRED', 'EMPTY_CART',
  'DETAILS_NOT_SAVED', 'QUOTE_SUPERSEDED', 'NEXT_REDIRECT', 'NEXT_NOT_FOUND'
]);

export function classify(kind: Kind, path: string, error: unknown) {
  if (!Object.hasOwn(codes, kind)) return null;
  if (error instanceof Error) {
    if (error.name === 'AbortError' || error.name === 'ZodError' || expected.has(error.message)) return null;
    const digest = 'digest' in error ? error.digest : undefined;
    if (typeof digest === 'string' &&
        /^(NEXT_REDIRECT|NEXT_NOT_FOUND|NEXT_HTTP_ERROR_FALLBACK|BAILOUT_TO_CLIENT_SIDE|DYNAMIC_SERVER_USAGE)(;|$)/.test(digest)) return null;
  }
  // Framework templates only. Never derive a route from the request or a dynamic parameter.
  const template = path.replace(/^\/\(information\)/, '').replace(/\/(?:route|page)$/, '');
  const route = templates.has(template) ? template : '/[unknown]';
  const code = route === '/api/auth/[...all]' ? 'AUTH_REGRESSION' :
    route === '/api/checkout' || route === '/api/checkout/quote' ? 'CHECKOUT_REGRESSION' : codes[kind];
  return {route, code};
}

export type Failure = NonNullable<ReturnType<typeof classify>>;
