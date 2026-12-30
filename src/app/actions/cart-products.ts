'use server';

import {checkLimit, requireCapacity} from '@/server/limits/store';

import {z} from 'zod';
import {routing} from '@/i18n/routing';
import {cartEdit, type CartEdit, type CartTransfer} from '@/lib/cart';
import {readStoreAuth} from '@/server/auth/store-session';
import {clearAccountCart, changeCartLine, getAccountCart, transferGuestCart} from '@/server/cart/card-items';
import {getDatabase} from '@/server/db';
import {getCatalogDatabase} from '@/server/catalog/publication';

async function account(expectedUser: string) {
  const {session} = await readStoreAuth();
  if (session.status !== 'authenticated' || session.user.id !== expectedUser) throw new Error('Cart session changed');
  await requireCapacity('cart', session.user.id);
  return session.user.id;
}

export async function readAccountCart(expectedUser: string) {
  const userId = await account(expectedUser);
  return getAccountCart(await getCatalogDatabase(), userId);
}

export async function mergeAccountCart(expectedUser: string, transfer: CartTransfer, version: string) {
  const userId = await account(expectedUser);
  return transferGuestCart(await getCatalogDatabase(), userId, transfer, version);
}

export async function setCartQuantity(expectedUser: string | null, locale: string, input: CartEdit) {
  const language = z.enum(routing.locales).safeParse(locale);
  if (!language.success || !cartEdit.safeParse(input).success) return 'unavailable';
  try {
    const {session} = await readStoreAuth();
    if (session.status === 'unavailable') return 'failed';
    const userId = session.status === 'authenticated' ? session.user.id : null;
    if (userId !== expectedUser) return 'sessionChanged';
    if (await checkLimit('cart', userId)) return 'failed';
    return await changeCartLine(await getCatalogDatabase(), userId, language.data, input);
  } catch {
    return 'failed';
  }
}

export async function clearStoreCart(expectedUser: string | null, version: string) {
  const {session} = await readStoreAuth();
  if (session.status === 'unavailable') return 'failed';
  const userId = session.status === 'authenticated' ? session.user.id : null;
  if (userId !== expectedUser) return 'sessionChanged';
  if (userId === null) return 'guest';
  if (await checkLimit('cart', userId)) return 'failed';
  return clearAccountCart(getDatabase(), userId, version);
}
