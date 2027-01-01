import 'server-only';
import {internalEmail} from '@/server/auth/contact';
import {createHmac, randomInt, timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {deployment} from '@/env/runtime';
import type {Prisma, PrismaClient} from '@/generated/prisma/client';
import type {StoreLocale} from '@/i18n/routing';
import {codeLifetimeSeconds, resendDelaySeconds} from '@/lib/auth';
import {newsletterChallengeId, newsletterCodePurpose, type NewsletterState, type NewsletterVerification} from '@/lib/newsletter';
import type {DeliverCode} from '@/server/auth/delivery';

type Database = Pick<PrismaClient, '$transaction' | 'user'>;

export async function getNewsletterState(db: Database, owner: string): Promise<NewsletterState> {
  const user = await db.user.findUniqueOrThrow({where: {id: owner},
    select: {email: true, emailVerified: true, newsletter: {select: {subscribed: true}}}});
  const email = internalEmail(user.email) ? '' : user.email;
  const verified = Boolean(email) && user.emailVerified;
  return {email, verified, subscribed: verified && Boolean(user.newsletter?.subscribed)};
}

async function lockAccount(tx: Prisma.TransactionClient, owner: string) {
  const [user] = await tx.$queryRaw<{id: string; email: string; emailVerified: boolean}[]>`
    SELECT id, email, "emailVerified" FROM "User" WHERE id = ${owner} FOR UPDATE`;
  if (!user) throw new Error('Account session changed');
  return user;
}

export function setNewsletterPreference(db: Database, owner: string, subscribed: boolean) {
  return db.$transaction(async tx => {
    const user = await lockAccount(tx, owner);
    if (subscribed && (!user.emailVerified || internalEmail(user.email))) throw new Error('Verify the account email first');
    // Duplicate requests preserve the time of the last actual preference change.
    await tx.$executeRaw`
      INSERT INTO "NewsletterPreference" ("userId", subscribed) VALUES (${owner}, ${subscribed})
      ON CONFLICT ("userId") DO UPDATE SET subscribed = excluded.subscribed, "updatedAt" = clock_timestamp()
      WHERE "NewsletterPreference".subscribed IS DISTINCT FROM excluded.subscribed`;
    return subscribed;
  });
}

async function claimedByOther(tx: Prisma.TransactionClient, owner: string, email: string) {
  return Boolean(await tx.user.findFirst({where: {id: {not: owner}, email: {equals: email, mode: 'insensitive'}}, select: {id: true}}));
}

const normalizedEmail = z.string().trim().toLowerCase().max(254).email().refine(email => !internalEmail(email));
const digest = (secret: string, owner: string, email: string, code: string) =>
  createHmac('sha256', secret).update(JSON.stringify([newsletterCodePurpose, owner, email, code])).digest('hex');

export async function verifyNewsletterEmail(db: Database, owner: string, address: string, code: string | null,
  locale: StoreLocale, secret: string, deliver: DeliverCode): Promise<NewsletterVerification> {
  if (deployment) return {status: 'unavailable'};
  const parsed = normalizedEmail.safeParse(address);
  if (!parsed.success || (code !== null && !/^\d{6}$/.test(code))) return {status: 'invalid'};
  const email = parsed.data;
  const id = newsletterChallengeId(owner);
  return db.$transaction(async tx => {
    const user = await lockAccount(tx, owner);
    if (user.emailVerified || (!internalEmail(user.email) && user.email.toLowerCase() !== email)) return {status: 'unavailable'};
    const challenge = await tx.verification.findUnique({where: {id}});
    const now = Date.now();
    if (code === null) {
      if (challenge) {
        const seconds = Math.ceil((challenge.createdAt.getTime() + resendDelaySeconds * 1000 - now) / 1000);
        if (seconds > 0) return {status: 'wait', seconds};
      }
      const otp = randomInt(1_000_000).toString().padStart(6, '0');
      const record = {identifier: newsletterCodePurpose + ':' + email, value: '0:' + digest(secret, owner, email, otp),
        createdAt: new Date(now), expiresAt: new Date(now + codeLifetimeSeconds * 1000)};
      await tx.verification.upsert({where: {id}, create: {id, ...record}, update: record});
      // A claimed address gets the same acknowledgement without sending a code to a different shopper.
      if (!await claimedByOther(tx, owner, email)) await deliver({channel: 'email', purpose: newsletterCodePurpose, locale, to: email, code: otp}, owner);
      return {status: 'sent'};
    }
    if (!challenge || challenge.expiresAt.getTime() <= now) return {status: 'expired'};
    if (challenge.identifier !== newsletterCodePurpose + ':' + email) return {status: 'invalid'};
    const [attempts, expected] = challenge.value.split(':');
    if (Number(attempts) >= 3) return {status: 'attempts'};
    if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(digest(secret, owner, email, code), 'hex'))) {
      const next = Number(attempts) + 1;
      await tx.verification.update({where: {id}, data: {value: next + ':' + expected}});
      return {status: next >= 3 ? 'attempts' : 'invalid'};
    }
    if (await claimedByOther(tx, owner, email)) return {status: 'unavailable'};
    await tx.user.update({where: {id: owner}, data: {email, emailVerified: true}});
    await tx.verification.delete({where: {id}});
    return {status: 'verified'};
  }, {timeout: 15_000});
}
