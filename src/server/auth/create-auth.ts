import 'server-only';
import {createHmac, randomUUID} from 'node:crypto';
import {betterAuth} from 'better-auth';
import {defineRequestState} from '@better-auth/core/context';
import {APIError, createAuthMiddleware} from 'better-auth/api';
import {prismaAdapter} from 'better-auth/adapters/prisma';
import {nextCookies} from 'better-auth/next-js';
import {customSession, emailOTP, phoneNumber} from 'better-auth/plugins';
import {accountDeletion} from './delete-account';
import {accountSessions} from './account-sessions';
import type {ServerEnv} from '@/env/schema';
import type {PrismaClient} from '@/generated/prisma/client';
import {storefrontTarget} from '@/env/origins';
import {storeLocale} from '@/i18n/routing';
import {codeLifetimeSeconds} from '@/lib/auth';
import type {DeliverCode} from './delivery';
import {canPrefillLocalCode, localAuthOrigin} from './local-code';
import {internalEmail, phoneFormat, normalizePhone} from './contact';
import {profileContacts} from './profile-contact';
import {demoSignIn} from './demo-sign-in';
import {hostedGoogle} from './google';
import {hostedHandler, isGoogleRedirect} from './hosted-routes';

const googleScopes = ['openid', 'email', 'profile'];
const emailCodePaths = new Set(['/sign-up/email', '/email-otp/send-verification-otp', '/email-otp/request-password-reset']);

type ClearInbox = (email: string, phone: string | null, owner: string) => Promise<void>;

export function createStoreAuth(db: PrismaClient, env: ServerEnv, deliver: DeliverCode, clearInbox: ClearInbox) {
  if (!localAuthOrigin(env)) throw new Error('Local sign-in requires a local deployment.');
  return configureAuth(db, env, deliver, clearInbox);
}

export function createHostedAuth(db: PrismaClient, env: ServerEnv, deliver: DeliverCode) {
  if (!storefrontTarget(env.BETTER_AUTH_URL) || !env.GOOGLE_CLIENT_ID?.trim() || !env.GOOGLE_CLIENT_SECRET?.trim()) {
    throw new Error('Hosted sign-in requires the configured Google client and origin.');
  }
  const auth = configureAuth(db, env, deliver);
  // Only expose the server reads used by the app and the explicitly supported HTTP endpoints.
  return {handler: hostedHandler(db, env, auth.handler),
    api: {getSession: auth.api.getSession, listStoreSessions: auth.api.listStoreSessions}};
}

function configureAuth(db: PrismaClient, env: ServerEnv, deliver: DeliverCode, clearInbox?: ClearInbox) {
  const local = localAuthOrigin(env);
  const origin = new URL(env.BETTER_AUTH_URL);
  // Keep the provider's names inside this callback until sign-in or account linking succeeds.
  const googleName = defineRequestState<{firstName: string; lastName: string | null} | null>(() => null);
  // Sign-up clones the Request before delivery. Keep only this request's successful local delivery.
  const demoCode = defineRequestState<string | null>(() => null);
  return betterAuth({
    appName: 'FOGHORNBAY',
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: prismaAdapter(db, {provider: 'postgresql', transaction: true}),
    emailAndPassword: {enabled: true, requireEmailVerification: true, revokeSessionsOnPasswordReset: true},
    emailVerification: {sendOnSignUp: true, autoSignInAfterVerification: true},
    onAPIError: local ? undefined : {errorURL: origin.origin + '/?authError=1'},
    socialProviders: env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? {
      google: {
        clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET,
        disableIdTokenSignIn: !local, disableDefaultScope: true, scope: googleScopes, includeGrantedScopes: false,
        async mapProfileToUser(profile) {
          const given = profile.given_name?.trim();
          const firstName = given || profile.name?.trim();
          if (firstName) await googleName.set({firstName, lastName: given && profile.family_name?.trim() || null});
          return {};
        }
      }
    } : {},
    account: {accountLinking: {trustedProviders: [], requireLocalEmailVerified: true}, encryptOAuthTokens: true,
      updateAccountOnSignIn: local},
    advanced: {cookiePrefix: 'foghorn-store', disableOriginCheck: false, ipAddress: {disableIpTracking: !local}},
    session: {cookieCache: {enabled: false}},
    // Hosted HTTP requests reserve the equivalent limits in PostgreSQL before Better Auth runs.
    rateLimit: {enabled: local, customRules: {
      '/profile/request-email': {window: 60, max: 3}, '/profile/request-phone': {window: 60, max: 3},
      '/profile/confirm-contact': {window: 60, max: 10},
      '/phone-number/send-otp': {window: 60, max: 3},
      '/demo/request-code': {window: 60, max: 6}, '/demo/confirm-code': {window: 60, max: 18}
    }},
    disabledPaths: ['/get-access-token', '/refresh-token', '/account-info', '/sign-in/phone-number',
      '/phone-number/request-password-reset', '/phone-number/reset-password'],
    // Provider/adapter errors can contain private parameters. Keep logs independent of request values.
    logger: {level: 'error', log: () => console.error('Authentication request failed.')},
    hooks: {before: createAuthMiddleware(async ctx => {
      if (!local && typeof ctx.body?.email === 'string' && internalEmail(ctx.body.email.trim())) {
        throw APIError.fromStatus('BAD_REQUEST', {message: 'Enter a deliverable email address.'});
      }
      if (!local && ctx.path === '/email-otp/send-verification-otp' && !['email-verification', 'sign-in'].includes(ctx.body?.type)) {
        throw APIError.fromStatus('BAD_REQUEST', {message: 'Unsupported email operation.'});
      }
      if (!local && ctx.path === '/sign-in/social' && !isGoogleRedirect(ctx.body, origin.origin)) {
        throw APIError.fromStatus('BAD_REQUEST', {message: 'Use Google sign-in from a store page.'});
      }
      if ((ctx.path === '/phone-number/send-otp' || ctx.path === '/phone-number/verify') && ctx.body?.phoneNumber !== undefined) {
        ctx.body.phoneNumber = normalizePhone(ctx.body.phoneNumber);
      }
      if ((ctx.path === '/sign-in/social' || ctx.path === '/link-social') && ctx.body?.provider === 'google' &&
        (Array.isArray(ctx.body.scopes) && ctx.body.scopes.some((scope: string) => !googleScopes.includes(scope)) || ctx.body.additionalParams)) {
        throw APIError.fromStatus('BAD_REQUEST', {message: 'Google sign-in accepts basic identity scopes only.'});
      }
    }), after: createAuthMiddleware(async ctx => {
      if (!local) return;
      const phone = ctx.path === '/phone-number/send-otp';
      if (!ctx.request || (!phone && !emailCodePaths.has(ctx.path)) ||
          new URL(ctx.request.url).origin !== origin.origin) return;
      if (!canPrefillLocalCode(env, ctx.request.headers, phone ? 'sms' : 'email')) return;
      const devOtp = await demoCode.get();
      const result = ctx.context.returned;
      if (!devOtp || result instanceof APIError || !result || typeof result !== 'object') return;
      ctx.setHeader('cache-control', 'private, no-store');
      return ctx.json({...result, devOtp});
    })},
    // Existing and new logins get one commerce identity.
    databaseHooks: {
      // A hosted account only needs the stable Google subject after the callback.
      account: local ? undefined : {create: {before: async account => {
        if (account.providerId !== 'google') return;
        const linked = await db.account.findFirst({where: {userId: account.userId, providerId: 'google'}, select: {id: true}});
        if (linked) return false;
        return {data: {...account, idToken: null}};
      }}},
      session: {create: {after: async session => {
        const userId = session.userId;
        const names = await googleName.get();
        const created = await db.customer.createMany({data: [{userId, ...names}], skipDuplicates: true});
        if (names && !created.count) {
          await db.customer.updateMany({where: {userId, firstName: null, lastName: null}, data: names});
        }
      }}}
    },
    plugins: [
      accountSessions(db),
      profileContacts(db, env, deliver),
      accountDeletion(db, clearInbox),
      emailOTP({
        overrideDefaultEmailVerification: true, expiresIn: codeLifetimeSeconds, allowedAttempts: 3,
        storeOTP: {hash: async code => createHmac('sha256', env.BETTER_AUTH_SECRET).update('email-otp:' + code).digest('hex')},
        async sendVerificationOTP({email, otp, type}, ctx) {
          const headers = ctx?.request?.headers ?? ctx?.headers;
          await deliver({channel: 'email', to: email, code: otp, purpose: type,
            locale: storeLocale(headers?.get('x-store-locale'))});
          if (headers && canPrefillLocalCode(env, headers, 'email')) await demoCode.set(otp);
        }
      }),
      ...(local ? [
        phoneNumber({
          expiresIn: codeLifetimeSeconds, allowedAttempts: 3, requireVerification: true,
          phoneNumberValidator: value => phoneFormat.test(value),
          async sendOTP({phoneNumber, code}, ctx) {
            await deliver({channel: 'sms', to: phoneNumber, code});
            if (ctx?.request && canPrefillLocalCode(env, ctx.request.headers, 'sms')) await demoCode.set(code);
          },
          signUpOnVerification: {getTempEmail: () => randomUUID() + '@phone.store.invalid', getTempName: () => 'Customer'}
        })
      ] : [hostedGoogle(env.GOOGLE_CLIENT_ID!, env.GOOGLE_CLIENT_SECRET!), demoSignIn(db, env, deliver)]),
      customSession(async ({user, session}) => ({user: {id: user.id, name: user.name}, session: {expiresAt: session.expiresAt}})),
      nextCookies()
    ]
  });
}
