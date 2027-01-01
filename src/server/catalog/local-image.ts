import 'server-only';
import type {PrismaClient} from '@/generated/prisma/client';
import {hasStorePublication} from './publication';

// Never give the hosted runtime direct access to the private gallery.
export async function localImageBytes(db:Pick<PrismaClient,'$queryRaw'>,url:string) {
  if (!/^\/local-catalog\/[a-f0-9]{64}\.jpg$/.test(url)) return null;
  if (await hasStorePublication(db)) {
    const [row] = await db.$queryRaw<{jpeg: Uint8Array | null}[]>`SELECT store_product_photo(${url}) AS jpeg`;
    return row?.jpeg ?? null;
  }
  return null;
}
