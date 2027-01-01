import 'server-only';
import {randomBytes, randomInt, randomUUID, timingSafeEqual} from 'node:crypto';
import {createAuthEndpoint} from 'better-auth/api';
import {setSessionCookie} from 'better-auth/cookies';
import {z} from 'zod';
import {codeLifetimeSeconds, resendDelaySeconds} from '@/lib/auth';
import type {PrismaClient} from '@/generated/prisma/client';
import type {ServerEnv} from '@/env/schema';
import {storeLocale} from '@/i18n/routing';
import {admitDemoEmail} from '@/server/limits/auth';
import type {Denial} from '@/server/limits/windows';
import type {DeliverCode} from './delivery';
import {contactCode, demoCookie as cookie, demoEmailId, demoHash as hash} from './contact-code';
import {internalEmail, normalizePhone, phoneFormat} from './contact';

const contact = z.strictObject({
  channel: z.literal('phone'),
  destination: z.string().max(30).transform(normalizePhone)
});
const confirmation = contact.extend({code: z.string().regex(/^\d{6}$/), name: z.string().trim().min(1).max(100).optional()});
class MailRefused extends Error {
  constructor(readonly denial: Denial) { super('Mailbox request refused'); }
}

// A displayed code demonstrates the flow. Only this browser's signed random binding can
// reopen its simulated account. Never look up a shopper by the submitted phone number.
export function demoSignIn(db: PrismaClient, env: ServerEnv, deliver: DeliverCode) {
  async function mailbox(key: string, headers: Headers, step: 'start' | 'resend' | 'confirm', code?: string) {
    const result = await db.$transaction(async tx => {
      // A phone alias alone never authenticates a shopper with a real mailbox.
      const [row] = await tx.$queryRaw<{id: string}[]>`
        SELECT u.id FROM "User" u JOIN "Account" a ON a."userId" = u.id
        WHERE a."providerId" = 'store-demo-phone' AND a."accountId" = ${key} FOR UPDATE OF u`;
      if (!row) return {error: 'OTP_EXPIRED'} as const;
      const account = await tx.account.findUnique({where: {providerId_accountId: {
        providerId: 'store-demo-phone', accountId: key
      }}, include: {user: true}});
      const user = account?.user;
      if (!user || user.id !== row.id || internalEmail(user.email) || !user.emailVerified) return {error: 'OTP_EXPIRED'} as const;
      const challenge = contactCode(env.BETTER_AUTH_SECRET, demoEmailId(user.id), key, user.email);
      if (step === 'confirm') {
        const error = await challenge.consume(tx, code!);
        return error ? {error} : {user};
      }
      const issued = await challenge.issue(tx, step === 'resend');
      if (issued.error) return {error: issued.error};
      const denied = await admitDemoEmail(tx, env, user.email);
      // Roll back a refused resend so its previous proof still works.
      if (denied) throw new MailRefused(denied);
      return {recipient: user.email, code: issued.code};
    }).catch((failure: unknown) => {
      if (!(failure instanceof MailRefused)) throw failure;
      return {error: failure.denial.code, retryAfter: failure.denial.retryAfter};
    });
    if (!('recipient' in result) || !result.recipient) return result;
    // Commit the quota reservation before any provider call, even on ambiguous delivery.
    await deliver({channel: 'email', purpose: 'sign-in', to: result.recipient, code: result.code,
      locale: storeLocale(headers.get('x-store-locale'))});
    return {requiresEmail: true} as const;
  }
  function emailEndpoint<P extends string>(path: P, resend: boolean) {
    return createAuthEndpoint(path, {
      method: 'POST', requireHeaders: true, body: contact.extend({code: z.string().regex(/^\d{6}$/).optional()})
    }, async ctx => {
      const {secret, internalAdapter} = ctx.context;
      const browser = await ctx.getSignedCookie(cookie, secret);
      if (!browser || (!resend && !ctx.body.code)) throw ctx.error('BAD_REQUEST');
      const key = hash(secret, browser, ctx.body.destination);
      const result = await mailbox(key, ctx.request!.headers, resend ? 'resend' : 'confirm', ctx.body.code);
      if ('error' in result && result.error) {
        if (result.error === 'RATE_LIMITED') {
          ctx.setHeader('retry-after', String('retryAfter' in result ? result.retryAfter : resendDelaySeconds));
          throw ctx.error('TOO_MANY_REQUESTS');
        }
        throw ctx.error('BAD_REQUEST', {code: result.error, message: 'Mailbox confirmation failed.'});
      }
      if ('user' in result && result.user) {
        const session = await internalAdapter.createSession(result.user.id);
        await setSessionCookie(ctx, {user: result.user, session});
      }
      return ctx.json({status: true});
    });
  }

  return {
    id: 'store-demo-phone',
    endpoints: {
      confirmDemoEmail: emailEndpoint('/demo/confirm-email', false),
      resendDemoEmail: emailEndpoint('/demo/resend-email', true),
      requestDemoCode: createAuthEndpoint('/demo/request-code', {
        method: 'POST', requireHeaders: true, body: contact
      }, async ctx => {
        if (!phoneFormat.test(ctx.body.destination)) {
          throw ctx.error('BAD_REQUEST', {code: 'INVALID_PHONE_NUMBER', message: 'Invalid phone number.'});
        }
        const {secret} = ctx.context;
        const browser = await ctx.getSignedCookie(cookie, secret) || randomBytes(32).toString('base64url');
        const key = hash(secret, browser, ctx.body.destination);
        const id = 'store-demo:' + key;
        const code = randomInt(1_000_000).toString().padStart(6, '0');
        const now = Date.now();
        const issued = await db.$transaction(async tx => {
          await tx.verification.deleteMany({where: {id, createdAt: {lte: new Date(now - resendDelaySeconds * 1000)}}});
          return tx.verification.createMany({skipDuplicates: true, data: [{
            id, identifier: id, value: '0:' + hash(secret, key, code),
            createdAt: new Date(now), expiresAt: new Date(now + codeLifetimeSeconds * 1000)
          }]});
        });
        if (!issued.count) {
          ctx.setHeader('retry-after', String(resendDelaySeconds));
          throw ctx.error('TOO_MANY_REQUESTS');
        }
        await ctx.setSignedCookie(cookie, browser, secret, {
          secure: true, httpOnly: true, sameSite: 'lax', path: '/', maxAge: ctx.context.sessionConfig.expiresIn
        });
        return ctx.json({demoCode: code});
      }),
      confirmDemoCode: createAuthEndpoint('/demo/confirm-code', {
        method: 'POST', requireHeaders: true, body: confirmation
      }, async ctx => {
        const {secret, internalAdapter} = ctx.context;
        const browser = await ctx.getSignedCookie(cookie, secret);
        if (!browser || !phoneFormat.test(ctx.body.destination)) throw ctx.error('BAD_REQUEST', {code: 'INVALID_OTP', message: 'Request a demo code in this browser.'});
        const {destination, code, name} = ctx.body;
        const key = hash(secret, browser, destination);
        const id = 'store-demo:' + key;
        const result = await db.$transaction(async tx => {
          // Serialize attempts and consume the challenge exactly once before issuing a session.
          const [challenge] = await tx.$queryRaw<{value: string; expiresAt: Date}[]>`
            SELECT value, "expiresAt" FROM "Verification" WHERE id = ${id} FOR UPDATE`;
          if (!challenge || challenge.expiresAt.getTime() <= Date.now()) return 'OTP_EXPIRED';
          const [attempts, digest] = challenge.value.split(':');
          if (Number(attempts) >= 3) return 'TOO_MANY_ATTEMPTS';
          if (!timingSafeEqual(Buffer.from(digest, 'hex'), Buffer.from(hash(secret, key, code), 'hex'))) {
            const next = Number(attempts) + 1;
            await tx.verification.update({where: {id}, data: {value: next + ':' + digest}});
            return next >= 3 ? 'TOO_MANY_ATTEMPTS' : 'INVALID_OTP';
          }
          await tx.verification.delete({where: {id}});
          const identity = {providerId: 'store-demo-phone', accountId: key};
          const account = await tx.account.findUnique({where: {providerId_accountId: identity}, select: {user: true}});
          if (account) return account.user;
          return tx.user.create({data: {
            id: randomUUID(), name: name || 'Customer', email: randomUUID() + '@demo.store.invalid',
            accounts: {create: {id: randomUUID(), ...identity}}, customer: {create: {orderPhone: destination}}
          }});
        });
        if (typeof result === 'string') throw ctx.error('BAD_REQUEST', {code: result, message: 'Demo code rejected.'});
        if (!internalEmail(result.email)) {
          const sent = await mailbox(key, ctx.request!.headers, 'start');
          if ('error' in sent && sent.error === 'RATE_LIMITED') {
            ctx.setHeader('retry-after', String('retryAfter' in sent ? sent.retryAfter : resendDelaySeconds));
            throw ctx.error('TOO_MANY_REQUESTS');
          }
          if (!('requiresEmail' in sent)) throw ctx.error('BAD_REQUEST');
          return ctx.json({requiresEmail: true});
        }
        const session = await internalAdapter.createSession(result.id);
        await setSessionCookie(ctx, {user: result, session});
        return ctx.json({status: true});
      })
    }
  };
}
