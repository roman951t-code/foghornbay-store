'use server';

import {checkLimit} from '@/server/limits/store';
import type {CancellationResult} from '@/lib/orders';
import {readStoreAuth} from '@/server/auth/store-session';
import {getDatabase} from '@/server/db';
import {cancelPendingOrder} from '@/server/orders/cancel';

export async function cancelOrder(owner: string, orderId: string): Promise<CancellationResult> {
  const {session} = await readStoreAuth();
  if (session.status === 'unavailable') return 'failed';
  if (session.status !== 'authenticated' || session.user.id !== owner) return 'sessionChanged';
  if (await checkLimit('orders', session.user.id)) return 'failed';
  return cancelPendingOrder(getDatabase(), session.user.id, orderId);
}
