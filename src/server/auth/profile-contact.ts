import 'server-only';
import {randomBytes, randomUUID} from 'node:crypto';
import {createAuthEndpoint, freshSessionMiddleware} from 'better-auth/api';
import {z} from 'zod';
import type {ServerEnv} from '@/env/schema';
import type {PrismaClient} from '@/generated/prisma/client';
import {storeLocale} from '@/i18n/routing';
import {resendDelaySeconds} from '@/lib/auth';
import {orderContacts, readProfile} from '@/server/account/profile';
import {newsletterChallengeId} from '@/lib/newsletter';
import {internalEmail, normalizePhone, phoneFormat} from './contact';
import {contactCode, contactCodeId, demoCookie, demoEmailId, demoHash} from './contact-code';
import type {DeliverCode} from './delivery';
import {canPrefillLocalCode, localAuthOrigin} from './local-code';

const base = z.strictObject({owner: z.string().min(1).max(128), revision: z.string().regex(/^[a-f0-9]{64}$/)});
const email = base.extend({email: z.string().trim().toLowerCase().max(254).pipe(z.email()).refine(v => !internalEmail(v))});
const phone = base.extend({phone: z.string().max(30).transform(normalizePhone).pipe(z.string().regex(phoneFormat))});
const proof = {code: z.string().regex(/^\d{6}$/)};
const confirm = z.union([email.extend(proof), phone.extend(proof)]);

export function profileContacts(db: PrismaClient, env: ServerEnv, deliver: DeliverCode) {
  const local = localAuthOrigin(env);
  function endpoint<P extends string>(path: P, body: typeof email | typeof phone | typeof confirm) {
    return createAuthEndpoint(path, {method: 'POST', requireHeaders: true, use: [freshSessionMiddleware], body}, async ctx => {
      ctx.setHeader('cache-control', 'private, no-store');
      const {user, session} = ctx.context.session;
      const {owner, revision} = ctx.body;
      if (owner !== user.id) throw ctx.error('CONFLICT', {code: 'ACCOUNT_CHANGED', message: 'Account changed.'});
      const channel = 'email' in ctx.body ? 'email' : 'phone';
      const target = 'email' in ctx.body ? ctx.body.email : ctx.body.phone;
      const submitted = 'code' in ctx.body ? ctx.body.code : undefined;
      const headers = ctx.request!.headers;
      const {secret} = ctx.context;
      const simulated = !local && channel === 'phone';
      let browser = simulated ? await ctx.getSignedCookie(demoCookie, secret) : null;
      if (simulated && !browser && !submitted) browser = randomBytes(32).toString('base64url');
      const alias = browser ? demoHash(secret, browser, target) : null;
      if (simulated && !alias) throw ctx.error('UNAUTHORIZED');
      const challenge = contactCode(secret, contactCodeId(owner, channel), session.id, revision, target, alias ?? '');
      const result = await db.$transaction(async tx => {
        const active = await tx.$queryRaw<{id: string}[]>`SELECT u.id FROM "User" u JOIN "Session" s ON s."userId" = u.id
          WHERE u.id = ${owner} AND s.id = ${session.id} AND s."expiresAt" > CURRENT_TIMESTAMP FOR UPDATE OF u, s`;
        const profile = active.length && await readProfile(tx, owner);
        if (!profile || profile.contactRevision[channel] !== revision) return {error: 'ACCOUNT_CHANGED'} as const;
        if (submitted) {
          const error = await challenge.consume(tx, submitted);
          if (error) return {error};
        }
        const taken = alias
          ? await tx.account.findFirst({where: {providerId: 'store-demo-phone', accountId: alias, userId: {not: owner}}, select: {id: true}})
          : await tx.user.findFirst({where: {id: {not: owner}, ...(channel === 'email'
            ? {email: {equals: target, mode: 'insensitive'}} : {phoneNumber: target})}, select: {id: true}});
        if (taken) return {error: 'CONTACT_UNAVAILABLE'} as const;
        if (!submitted) {
          const issued = await challenge.issue(tx);
          if (issued.error) return {error: issued.error};
          return {code: issued.code};
        }

        const invalidate = [demoEmailId(owner), contactCodeId(owner, 'email'), contactCodeId(owner, 'phone')];
        const identifiers: string[] = [];
        if (channel === 'email') {
          await tx.user.update({where: {id: owner}, data: {email: target, emailVerified: true}});
          invalidate.push(newsletterChallengeId(owner));
          for (const value of [profile.email, target].filter(Boolean)) {
            identifiers.push(...['sign-in', 'email-verification', 'forget-password', 'change-email'].map(type => type + '-otp-' + value));
          }
        } else if (alias) {
          // A displayed demo code creates a browser alias only. It proves no ownership of an SMS number.
          await tx.account.deleteMany({where: {userId: owner, providerId: 'store-demo-phone'}});
          await tx.account.create({data: {id: randomUUID(), userId: owner, providerId: 'store-demo-phone', accountId: alias}});
          invalidate.push('store-demo:' + alias);
        } else {
          await tx.user.update({where: {id: owner}, data: {phoneNumber: target, phoneNumberVerified: true}});
          for (const value of [profile.phone, target].filter(Boolean)) {
            identifiers.push('phone-number-otp-' + value, 'phone-number-reset-' + value);
          }
        }
        const contacts = orderContacts({...profile.contacts, [channel]: target}, profile.notificationMethod);
        await tx.customer.upsert({where: {userId: owner}, create: {userId: owner, ...contacts}, update: contacts});
        await tx.verification.deleteMany({where: {OR: [{id: {in: invalidate}}, {identifier: {in: identifiers}},
          {value: owner, identifier: {startsWith: 'reset-password:'}}]}});
        await tx.session.deleteMany({where: {userId: owner, id: {not: session.id}}});
        return {profile: await readProfile(tx, owner)};
      });
      if ('error' in result && result.error) {
        if (result.error === 'RATE_LIMITED') {
          ctx.setHeader('retry-after', String(resendDelaySeconds));
          throw ctx.error('TOO_MANY_REQUESTS');
        }
        throw ctx.error('BAD_REQUEST', {code: result.error, message: 'Contact change rejected.'});
      }
      if (browser) await ctx.setSignedCookie(demoCookie, browser, secret, {
        secure: true, httpOnly: true, sameSite: 'lax', path: '/', maxAge: ctx.context.sessionConfig.expiresIn
      });
      if (!result.code) return ctx.json({profile: result.profile});
      const code = result.code;
      if (simulated) return ctx.json({sent: true, demoCode: code});
      // Release the account lock before waiting for the delivery provider.
      const message = channel === 'phone' ? {channel: 'sms' as const, to: target, code} :
        {channel: 'email' as const, purpose: 'change-email' as const, locale: storeLocale(headers.get('x-store-locale')), to: target, code};
      await deliver(message, owner);
      const prefill = new URL(ctx.request!.url).origin === new URL(env.BETTER_AUTH_URL).origin &&
        canPrefillLocalCode(env, headers, message.channel);
      return ctx.json({sent: true, ...(prefill && {devOtp: code})});
    });
  }
  return {id: 'store-profile-contacts', endpoints: {
    requestProfileEmail: endpoint('/profile/request-email', email),
    requestProfilePhone: endpoint('/profile/request-phone', phone),
    confirmProfileContact: endpoint('/profile/confirm-contact', confirm)
  }};
}
