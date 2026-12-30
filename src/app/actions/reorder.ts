'use server';

import {checkLimit} from '@/server/limits/store';
import {hasLocale} from 'next-intl';
import {routing} from '@/i18n/routing';
import type {ReorderResult} from '@/lib/orders';
import {readStoreAuth} from '@/server/auth/store-session';
import {getCatalogDatabase} from '@/server/catalog/publication';
import {reorder} from '@/server/orders/reorder';

export async function reorderItems(owner: string, locale: string, orderId: string, attemptId: string): Promise<ReorderResult> {
  if (!hasLocale(routing.locales, locale)) return {status: 'missing'};
  const {session} = await readStoreAuth();
  if (session.status === 'unavailable') return {status: 'failed'};
  if (session.status !== 'authenticated' || session.user.id !== owner) return {status: 'sessionChanged'};
  if (await checkLimit('orders', session.user.id)) return {status: 'failed'};
  return reorder(await getCatalogDatabase(), session.user.id, locale, orderId, attemptId);
}
