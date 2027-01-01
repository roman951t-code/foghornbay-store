import 'server-only';
import {createAuthEndpoint, freshSessionMiddleware} from 'better-auth/api';
import {deleteSessionCookie} from 'better-auth/cookies';
import {z} from 'zod';
import type {PrismaClient} from '@/generated/prisma/client';
import {contactCodeId, demoEmailId} from './contact-code';
import {newsletterChallengeId} from '@/lib/newsletter';

export function accountDeletion(db: PrismaClient, clearInbox?: (email: string, phone: string | null, owner: string) => Promise<void>) {
  return {
    id: 'store-account-deletion',
    endpoints: {
      deleteStoreAccount: createAuthEndpoint('/delete-store-account', {
        method: 'POST', requireHeaders: true, use: [freshSessionMiddleware],
        body: z.strictObject({owner: z.string().min(1).max(128)})
      }, async ctx => {
        ctx.setHeader('cache-control', 'private, no-store');
        const {user, session} = ctx.context.session;
        if (ctx.body.owner !== user.id) throw ctx.error('CONFLICT', {code: 'ACCOUNT_CHANGED', message: 'Account changed.'});
        await db.$transaction(async tx => {
          // Serialize against profile changes and session revocation before erasing the login.
          const active = await tx.$queryRaw<{id: string}[]>`
            SELECT u.id FROM "User" u JOIN "Session" s ON s."userId" = u.id
            WHERE u.id = ${user.id} AND s.id = ${session.id} AND s."expiresAt" > CURRENT_TIMESTAMP
            FOR UPDATE OF u, s`;
          if (!active.length) throw ctx.error('UNAUTHORIZED');
          const login = await tx.user.findUniqueOrThrow({where: {id: user.id}, select: {email: true, phoneNumber: true, customer: {select: {id: true}}}});
          const identifiers = ['sign-in', 'email-verification', 'forget-password', 'change-email'].map(type => type + '-otp-' + login.email);
          identifiers.push(login.email);
          if (login.phoneNumber) identifiers.push('phone-number-otp-' + login.phoneNumber, 'phone-number-reset-' + login.phoneNumber);
          await tx.verification.deleteMany({where: {OR: [
            {id: {in: [newsletterChallengeId(user.id), demoEmailId(user.id),
              contactCodeId(user.id, 'email'), contactCodeId(user.id, 'phone')]}},
            {identifier: {in: identifiers}},
            {value: user.id, identifier: {startsWith: 'reset-password:'}}
          ]}});
          // FK cascades revoke all logins and erase the customer, including orders and receipts.
          await tx.user.delete({where: {id: user.id}});
          // A pre-migration database would only detach the customer. Roll that change back.
          if (login.customer && await tx.customer.findUnique({where: {id: login.customer.id}})) {
            throw ctx.error('INTERNAL_SERVER_ERROR');
          }
          await clearInbox?.(login.email, login.phoneNumber, user.id);
        }, {isolationLevel: 'Serializable'});
        deleteSessionCookie(ctx);
        return ctx.json({deleted: true});
      })
    }
  };
}
