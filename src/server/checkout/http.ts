import 'server-only';
import {z} from 'zod';
import en from '../../../messages/en.json';
import uk from '../../../messages/uk.json';
import {storeLocale} from '@/i18n/routing';
import {getServerEnv} from '@/env/server';
import {boundedJson, maxBytes, tooLarge} from '@/server/limits/body';
import {checkLimit} from '@/server/limits/store';
import {readStoreAuth} from '@/server/auth/store-session';
import {reportFailure} from '@/server/diagnostics/report';

const errors = {en: en.CheckoutErrors, uk: uk.CheckoutErrors};
type Code = keyof typeof en.CheckoutErrors;
const statusFor: Record<Code, number> = {
  UNAUTHENTICATED: 401, FORBIDDEN: 403, VALIDATION_FAILED: 400, OUT_OF_STOCK: 409, PRICE_CHANGED: 409,
  QUOTE_EXPIRED: 409, CART_CHANGED: 409, COUPON_INVALID: 409, IDEMPOTENCY_CONFLICT: 409, QUOTE_USED: 409,
  QUOTE_CONFIRMATION_REQUIRED: 409, RATE_LIMITED: 429, UNAVAILABLE: 503, ADDRESS_REQUIRED: 422, EMPTY_CART: 409,
  DETAILS_NOT_SAVED: 409, QUOTE_SUPERSEDED: 409
};
export function checkoutResponse(body: unknown, status = 200, extra?: Record<string, string>) {
  return Response.json(body, {status, headers: {'Cache-Control': 'private, no-store', ...extra}});
}
export function checkoutError(request: Request, code: Code, status = statusFor[code], headers?: Record<string, string>) {
  const locale = storeLocale(request.headers.get('x-store-locale'));
  return checkoutResponse({code, message: errors[locale][code]}, status, headers);
}

export async function checkoutPost(route: '/api/checkout' | '/api/checkout/quote', request: Request,
  handle: (userId: string, body: unknown) => Promise<Response>,
  replay?: (userId: string, body: unknown) => Promise<Response | null>) {
  try {
    if (request.headers.get('origin') !== new URL(getServerEnv().BETTER_AUTH_URL).origin) return checkoutError(request, 'FORBIDDEN');
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return checkoutError(request, 'VALIDATION_FAILED', 415);
    }
    if (Number(request.headers.get('content-length')) > maxBytes) return checkoutError(request, 'VALIDATION_FAILED', 413);
    const {session} = await readStoreAuth();
    if (session.status === 'unavailable') {
      reportFailure('route', route);
      return checkoutError(request, 'UNAVAILABLE');
    }
    if (session.status !== 'authenticated') return checkoutError(request, 'UNAUTHENTICATED');
    const expectedUser = request.headers.get('x-checkout-user');
    if (expectedUser !== null && expectedUser !== session.user.id) return checkoutError(request, 'FORBIDDEN');
    const body = await boundedJson(request);
    if (body === tooLarge) return checkoutError(request, 'VALIDATION_FAILED', 413);
    const denied = await checkLimit('checkout', session.user.id);
    if (denied) {
      // A lost response must not hide a committed receipt. This fallback can only read.
      if (replay && request.headers.has('idempotency-key') && !await checkLimit('receipt', session.user.id)) {
        const receipt = await replay(session.user.id, body);
        if (receipt) return receipt;
      }
      if (denied.code === 'UNAVAILABLE') reportFailure('route', route);
      return checkoutError(request, denied.code, statusFor[denied.code], {'Retry-After': String(denied.retryAfter)});
    }
    const response = await handle(session.user.id, body);
    if (response.status >= 500) reportFailure('route', route);
    return response;
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError) return checkoutError(request, 'VALIDATION_FAILED');
    reportFailure('route', route, error);
    return checkoutError(request, 'UNAVAILABLE');
  }
}
