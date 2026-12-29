import 'server-only';
import {deployment} from '@/env/runtime';
import {getServerEnv} from '@/env/server';
import type {Prisma} from '@/generated/prisma/client';
import {getDatabase} from '@/server/db';
import {networkIdentity, reserve, unavailable, type Denial} from './windows';

// Requests per rolling minute. Signed-in work is charged to the authenticated account.
export const perMinute = {
  search: 120, compare: 30, tree: 30, health: 30, home: 60, checkout: 60, receipt: 30,
  profile: 20, review: 12, orders: 20, preferences: 20, visits: 90,
  wishlist: 120, savedPages: 180, cart: 120, basket: 180, coupon: 30, session: 120
} as const;
type Operation = keyof typeof perMinute;

export async function checkLimit(operation: Operation, owner: string | null = null,
  tx?: Pick<Prisma.TransactionClient, '$queryRaw'>): Promise<Denial | null> {
  try {
    const subject = owner !== null ? 'user:' + owner : deployment ? 'network:' + networkIdentity() : 'loopback';
    return await reserve(tx ?? getDatabase(), getServerEnv().BETTER_AUTH_SECRET,
      [[operation, subject, perMinute[operation], 60]]);
  } catch {
    return unavailable;
  }
}

// A rejected server action uses the caller's existing recoverable failure state.
export async function requireCapacity(operation: Operation, owner: string | null) {
  const failure = await checkLimit(operation, owner);
  if (failure) throw new Error(failure.code);
}
