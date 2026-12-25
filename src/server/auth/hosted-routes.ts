import 'server-only';
import type {PrismaClient} from '@/generated/prisma/client';
import type {ServerEnv} from '@/env/schema';
import {admitAuth} from '@/server/limits/auth';

const allowed = new Set([
  'POST /api/auth/sign-up/email', 'POST /api/auth/sign-in/email', 'POST /api/auth/sign-in/email-otp',
  'POST /api/auth/email-otp/send-verification-otp', 'POST /api/auth/email-otp/verify-email',
  'POST /api/auth/email-otp/request-password-reset', 'POST /api/auth/email-otp/reset-password',
  'POST /api/auth/demo/request-code', 'POST /api/auth/demo/confirm-code',
  'POST /api/auth/sign-in/social', 'GET /api/auth/callback/google', 'POST /api/auth/sign-out',
  'GET /api/auth/get-session', 'GET /api/auth/account-sessions', 'POST /api/auth/end-account-session',
  'POST /api/auth/profile/request-email', 'POST /api/auth/profile/request-phone', 'POST /api/auth/profile/confirm-contact',
  'POST /api/auth/demo/confirm-email', 'POST /api/auth/demo/resend-email',
  'POST /api/auth/delete-store-account'
]);

// The storefront refreshes its session from the HttpOnly cookie. It never needs a bearer token in JSON.
const cookieOnly = new Set([
  '/api/auth/sign-up/email', '/api/auth/sign-in/email', '/api/auth/sign-in/email-otp', '/api/auth/email-otp/verify-email'
]);

const signInFields = new Set(['provider', 'callbackURL', 'errorCallbackURL', 'disableRedirect']);

function storePage(value: unknown, origin: string) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || !URL.canParse(value, origin)) return false;
  const url = new URL(value, origin);
  return url.origin === origin && !url.pathname.startsWith('//') && !/^\/api(?:\/|$)/.test(url.pathname);
}

// Only the redirect flow is available. The shopper cannot supply tokens or override provider settings.
export function isGoogleRedirect(body: Record<string, unknown>, origin: string) {
  return body?.provider === 'google' && body.disableRedirect === true && Object.keys(body).every(key => signInFields.has(key)) &&
    storePage(body.callbackURL, origin) && storePage(body.errorCallbackURL, origin) &&
    new URL(String(body.errorCallbackURL), origin).searchParams.get('authError') === '1';
}

export function hostedHandler(db: PrismaClient, env: ServerEnv, handle: (request: Request) => Promise<Response>) {
  const origin = env.BETTER_AUTH_URL;
  return async (request: Request) => {
    const url = new URL(request.url);
    const headers = {'Cache-Control': 'private, no-store'};
    if (!allowed.has(request.method + ' ' + url.pathname)) return new Response(null, {status: 404, headers});
    if (url.origin !== origin || (request.method === 'POST' && request.headers.get('origin') !== origin)) {
      return new Response(null, {status: 403, headers});
    }
    const admitted = await admitAuth(db, env, request);
    if (admitted instanceof Response) return admitted;
    const response = await handle(admitted);
    if (response.status === 429 && !response.headers.has('retry-after')) {
      response.headers.set('Retry-After', response.headers.get('x-retry-after') ?? '60');
    }
    response.headers.set('Cache-Control', 'private, no-store');
    if (response.ok && cookieOnly.has(url.pathname)) {
      response.headers.delete('content-length');
      return Response.json({status: true}, {headers: response.headers});
    }
    if (url.pathname === '/api/auth/callback/google') {
      response.headers.set('Referrer-Policy', 'no-referrer');
      const location = response.headers.get('location');
      if (location) {
        // Do not forward provider diagnostics to the page, history or request logs.
        const target = new URL(location, origin);
        if (target.origin !== origin || target.pathname.startsWith('//')) {
          response.headers.set('location', '/?authError=1');
        } else if (target.searchParams.get('authError') === '1') {
          const cancelled = target.searchParams.get('error') === 'access_denied';
          target.searchParams.delete('error');
          target.searchParams.delete('error_description');
          if (cancelled) target.searchParams.set('error', 'access_denied');
          response.headers.set('location', target.pathname + target.search + target.hash);
        }
      }
    }
    return response;
  };
}
