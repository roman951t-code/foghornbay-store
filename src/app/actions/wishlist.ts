'use server';

import {z} from 'zod';
import {routing} from '@/i18n/routing';
import {readStoreAuth} from '@/server/auth/store-session';
import {getDatabase} from '@/server/db';
import {getCatalogDatabase} from '@/server/catalog/publication';
import {requireCapacity} from '@/server/limits/store';
import {parseCatalogQuery} from '@/lib/catalog-query';
import {cabinetPageSize} from '@/lib/cabinet-pages';
import {savedBatchSize} from '@/lib/wishlist-pages';
import {queryListing} from '@/server/catalog/listing';
import {getWishlistPage, savedIds, savedLinks, updateWishlist} from '@/server/wishlist/items';

function batch(ids: string[]) {
  if (!Array.isArray(ids) || ids.length > savedBatchSize) throw new RangeError('Too many saved products');
  return z.array(z.uuid()).parse(ids).map(id => id.toLowerCase());
}

async function owner(expectedUser: string, write = false) {
  const {session} = await readStoreAuth();
  if (session.status !== 'authenticated' || session.user.id !== expectedUser) throw new Error('Wishlist session changed');
  await requireCapacity(write ? 'wishlist' : 'savedPages', session.user.id);
  return session.user.id;
}

export async function loadWishlist(expectedUser: string, guestIds: string[]) {
  const ids = batch(guestIds);
  const userId = await owner(expectedUser, true);
  return updateWishlist(await getCatalogDatabase(), userId, ids, [], undefined, true);
}

export async function readSavedIds(expectedUser: string, after?: string) {
  return savedIds(getDatabase(), await owner(expectedUser), z.uuid().optional().parse(after));
}

export async function readSavedLinks(expectedUser: string, locale: string, after: string) {
  const userId = await owner(expectedUser);
  return savedLinks(await getCatalogDatabase(), z.enum(routing.locales).parse(locale), userId,
    z.string().min(1).max(512).parse(after));
}

export async function setSavedProduct(expectedUser: string, id: string, locale: string, present: boolean) {
  const userId = await owner(expectedUser, true);
  const product = z.uuid().parse(id);
  return updateWishlist(await getCatalogDatabase(), userId, z.boolean().parse(present) ? [product] : [], present ? [] : [product],
    z.enum(routing.locales).parse(locale), true);
}

async function pageOwner(expectedUser: string | null) {
  const {session} = await readStoreAuth();
  const user = session.status === 'authenticated' ? session.user.id : null;
  if (session.status === 'unavailable' || user !== expectedUser) throw new Error('Wishlist session changed');
  await requireCapacity('savedPages', user);
  return user;
}

export async function readGuestRanks(locale: string, guestIds: string[]) {
  const productIds = batch(guestIds);
  const language = z.enum(routing.locales).parse(locale);
  await pageOwner(null);
  return (await getCatalogDatabase()).$transaction(tx => queryListing(tx, language, parseCatalogQuery({}),
    {productIds, sortByCardOffer: true, rankOnly: true}), {isolationLevel: 'RepeatableRead'});
}

export async function readSavedPage(locale: string, guestIds: string[], expectedUser: string | null, page: number, size: number, sort: string) {
  const language = z.enum(routing.locales).parse(locale);
  const ids = batch(guestIds);
  const user = await pageOwner(expectedUser);
  const query = parseCatalogQuery({page: String(z.int().positive().parse(page)), perPage: String(cabinetPageSize(size, 16)),
    sort: z.enum(['newest', 'price-asc', 'price-desc']).parse(sort)});
  return getWishlistPage(await getCatalogDatabase(), language, user, user === null ? ids : [], query);
}

export async function clearSavedProducts(expectedUser: string) {
  const userId = await owner(expectedUser, true);
  await getDatabase().wishlistItem.deleteMany({where: {customer: {userId}}});
}
