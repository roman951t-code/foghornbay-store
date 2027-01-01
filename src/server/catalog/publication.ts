import 'server-only';
import {cache} from 'react';
import type {PrismaClient, StoreLocale} from '@/generated/prisma/client';
import {prepareCatalog} from '@/server/db/catalog-pool';
import {getDatabase} from '@/server/db';

type Reader = Pick<PrismaClient, '$queryRaw'>;
const installed = new WeakSet<Reader>();

// Older storefront databases can still serve their bundled catalog. Never cache
// absence across requests, so an upgrade does not require recycling every worker.
export async function hasStorePublication(db: Reader) {
  if (installed.has(db)) return true;
  const [row] = await db.$queryRaw<{ready: boolean}[]>`
    SELECT to_regprocedure('store_apply_due()') IS NOT NULL AS ready`;
  if (row.ready) installed.add(db);
  return row.ready;
}

// Use the existing Node connection pool before starting the catalog snapshot.
// React shares the check within one page render only. No timer or edge database.
export const getCatalogDatabase = cache(() => prepareCatalog(async () => {
  const db = getDatabase();
  if (await hasStorePublication(db)) {
    await db.$queryRaw`SELECT store_apply_due()`;
  }
  return db;
}));

type Seo = {title: string; description: string};

export async function readProductSeo(db: Reader, id: string, locale: StoreLocale): Promise<Seo | undefined> {
  if (await hasStorePublication(db)) {
    const [row] = await db.$queryRaw<Seo[]>`SELECT * FROM store_product_seo(${id}::uuid, ${locale}::text)`;
    return row;
  }
}
