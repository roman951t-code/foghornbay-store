import 'server-only';
import {z} from 'zod';
import type {PrismaClient} from '@/generated/prisma/client';
import type {ServerEnv} from '@/env/schema';
import {storefrontTarget} from '@/env/origins';
import {internalEmail} from '@/server/auth/contact';
import {boundedJson, tooLarge} from './body';
import {networkIdentity, rejection, reserve, unavailable, type Budget} from './windows';

const sends = new Set(['/profile/request-email', '/sign-up/email', '/email-otp/send-verification-otp', '/email-otp/request-password-reset']);
const confirmations = new Set(['/sign-in/email-otp', '/email-otp/verify-email', '/email-otp/reset-password']);
const day = 86400;

function rules(path: string, ip: string, email: string, preview: boolean): Budget[] {
  // Retain the provider's per-path bursts across processes and add cross-path limits.
  if (sends.has(path)) {
    const perDay = preview ? 10 : 90;
    return [
      [path, ip, 3, path === '/sign-up/email' ? 10 : 60],
      ['send-client', ip, 10, 900], ['send-recipient', email, 3, 900], ['recipient-day', email, 6, day],
      ['sender-day', 'store', perDay, day], ['sender-month', 'store', perDay * 30, 31 * day]
    ];
  }
  if (confirmations.has(path)) return [[path, ip, 3, 60], ['verify-email', email, 9, 900]];
  switch (path) {
    case '/sign-in/email': return [[path, ip, 3, 10], ['password', email, 10, 900]];
    case '/sign-in/social': return [[path, ip, 3, 10], ['google-start', ip, 12, 900]];
    case '/profile/request-phone': return [[path, ip, 3, 60]];
    case '/profile/confirm-contact': return [[path, ip, 10, 60]];
    case '/demo/confirm-email': return [[path, ip, 9, 60]];
    case '/demo/resend-email': return [[path, ip, 3, 60]];
    case '/demo/request-code': return [[path, ip, 6, 60], ['demo-start', ip, 20, 900]];
    case '/demo/confirm-code': return [[path, ip, 18, 60], ['demo-confirm', ip, 45, 900]];
    case '/delete-store-account': return [[path, ip, 6, 60]];
    case '/end-account-session': return [[path, ip, 30, 60]];
    default: return [[path, ip, 100, 10]];
  }
}

// The mailbox is resolved from the browser alias only after the simulated phone step succeeds.
export function admitDemoEmail(db: Pick<PrismaClient, '$queryRaw'>, env: ServerEnv, email: string) {
  const target = storefrontTarget(env.BETTER_AUTH_URL);
  if (!target) throw new Error('Hosted email requires a store origin.');
  return reserve(db, env.BETTER_AUTH_SECRET,
    rules('/profile/request-email', networkIdentity(), email.toLowerCase(), target.stage === 'preview'));
}

function invalid(status: number) {
  return Response.json({code: 'BAD_REQUEST'}, {status, headers: {'Cache-Control': 'private, no-store'}});
}

// Runs after the hosted method, path and origin checks, before any provider or account writes.
export async function admitAuth(db: PrismaClient, env: ServerEnv, request: Request): Promise<Request | Response> {
  try {
    const target = storefrontTarget(env.BETTER_AUTH_URL);
    if (!target) return rejection(unavailable);
    const ip = networkIdentity();
    const path = new URL(request.url).pathname.slice('/api/auth'.length);
    let email = '';
    if (request.method === 'POST') {
      if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return invalid(415);
      const body = await boundedJson(request);
      if (body === tooLarge) return invalid(413);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return invalid(400);
      if (sends.has(path) || confirmations.has(path) || path === '/sign-in/email') {
        const parsed = z.string().trim().max(254).pipe(z.email()).safeParse('email' in body && body.email);
        if (!parsed.success || internalEmail(parsed.data)) return invalid(400);
        email = parsed.data.toLowerCase();
        if (path === '/email-otp/send-verification-otp' &&
          (!('type' in body) || (body.type !== 'sign-in' && body.type !== 'email-verification'))) return invalid(400);
      }
      const headers = new Headers(request.headers);
      headers.delete('content-length');
      request = new Request(request.url, {method: 'POST', headers, body: JSON.stringify(body), signal: request.signal});
    }
    const denied = await reserve(db, env.BETTER_AUTH_SECRET, rules(path, ip, email, target.stage === 'preview'));
    return denied ? rejection(denied) : request;
  } catch (error) {
    return error instanceof SyntaxError ? invalid(400) : rejection(unavailable);
  }
}
