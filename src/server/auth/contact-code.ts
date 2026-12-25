import 'server-only';
import {createHmac, randomInt, timingSafeEqual} from 'node:crypto';
import type {Prisma} from '@/generated/prisma/client';
import {codeLifetimeSeconds, resendDelaySeconds} from '@/lib/auth';

type Tx = Prisma.TransactionClient;
export const contactCodeId = (owner: string, channel: 'email' | 'phone') => 'profile-' + channel + ':' + owner;
export const demoEmailId = (owner: string) => 'demo-email:' + owner;
export const demoCookie = '__Host-foghorn-demo';
export const demoHash = (secret: string, ...fields: string[]) =>
  createHmac('sha256', secret).update(JSON.stringify(['store-demo', ...fields])).digest('hex');

export function contactCode(secret: string, id: string, ...binding: string[]) {
  const digest = (...values: string[]) =>
    createHmac('sha256', secret).update(JSON.stringify(['store-contact', id, ...binding, ...values])).digest('hex');
  const identifier = 'contact:' + digest();

  // The caller holds the user row lock for the entire operation, including credential updates.
  return {
    async issue(tx: Tx, resendOnly = false) {
      const previous = await tx.verification.findUnique({where: {id}});
      const now = Date.now();
      if (resendOnly && (!previous || previous.identifier !== identifier || previous.expiresAt.getTime() <= now)) {
        return {error: 'OTP_EXPIRED'} as const;
      }
      if (previous && previous.createdAt.getTime() + resendDelaySeconds * 1000 > now) {
        return {error: 'RATE_LIMITED'} as const;
      }
      const code = randomInt(1_000_000).toString().padStart(6, '0');
      const data = {identifier, value: '0:' + digest(code), createdAt: new Date(now),
        expiresAt: new Date(now + codeLifetimeSeconds * 1000)};
      await tx.verification.upsert({where: {id}, create: {id, ...data}, update: data});
      return {code} as const;
    },
    async consume(tx: Tx, code: string) {
      const stored = await tx.verification.findUnique({where: {id}});
      if (!stored || stored.identifier !== identifier || stored.expiresAt.getTime() <= Date.now()) return 'OTP_EXPIRED';
      const [attempts, expected] = stored.value.split(':');
      if (Number(attempts) >= 3) return 'TOO_MANY_ATTEMPTS';
      if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(digest(code), 'hex'))) {
        const next = Number(attempts) + 1;
        await tx.verification.update({where: {id}, data: {value: next + ':' + expected}});
        return next >= 3 ? 'TOO_MANY_ATTEMPTS' : 'INVALID_OTP';
      }
      await tx.verification.delete({where: {id}});
      return null;
    }
  };
}
