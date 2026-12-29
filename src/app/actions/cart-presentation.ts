'use server';

import {requireCapacity} from '@/server/limits/store';

import {z} from 'zod';
import {routing} from '@/i18n/routing';
import type {CartSnapshot} from '@/lib/cart';
import {readStoreAuth} from '@/server/auth/store-session';
import {getCartPresentationBatch} from '@/server/cart/presentation';
import {eligibleCoupon} from '@/server/pricing/price-basket';
import {readExchangeRate} from '@/server/pricing/exchange-rates';
import {getDatabase} from '@/server/db';
import {getCatalogDatabase} from '@/server/catalog/publication';

export async function readCartPresentationBatch(expectedUser: string | null, locale: string, batch: CartSnapshot) {
  const language = z.enum(routing.locales).parse(locale);
  const {session} = await readStoreAuth();
  const userId = session.status === 'authenticated' ? session.user.id : null;
  if (session.status === 'unavailable' || userId !== expectedUser) throw new Error('Cart session changed');
  await requireCapacity('basket', userId);
  return getCartPresentationBatch(await getCatalogDatabase(), userId, language, batch);
}

export async function readCartCoupon(expectedUser: string | null, input: string, fxVersion: number | null) {
  const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{0,63}$/).safeParse(input);
  if (!code.success) return null;
  const {session} = await readStoreAuth();
  const userId = session.status === 'authenticated' ? session.user.id : null;
  if (session.status === 'unavailable' || userId !== expectedUser) throw new Error('Cart session changed');
  await requireCapacity('coupon', userId);
  return getDatabase().$transaction(async tx => {
    const customer = userId ? await tx.customer.findUnique({where: {userId}, select: {id: true}}) : null;
    try {
      const terms = await eligibleCoupon(tx, code.data, new Date(), customer?.id);
      const rate = await readExchangeRate(tx, fxVersion ?? undefined);
      return {terms, usdToUah: rate?.usdToUah ?? null};
    } catch (error) {
      if (error instanceof Error && error.message === 'COUPON_INVALID') return null;
      throw error;
    }
  }, {isolationLevel: 'RepeatableRead'});
}
