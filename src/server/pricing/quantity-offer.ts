import 'server-only';
import type {Prisma} from '@/generated/prisma/client';

import demo from '../../../prisma/fixtures/demo/products.json';
import additions from '../../../prisma/fixtures/hosted/products.json';

// Resolve the demo campaign once from the same order as the catalog. Sorting,
// pagination and out-of-stock products never move the offer to a different SKU.
const participatingModels = new Set([...demo, ...additions]
  .filter((_, index) => (index + 1) % 7 === 0)
  .map(product => product.slug));

export function hasQuantityOffer(slug: string) {
  return participatingModels.has(slug);
}

// Read the same SKU rules in every runtime, inside the caller's pricing transaction.
// JSON projection also yields null on schemas predating the quantityOffer column.
export async function quantityRules(tx: Pick<Prisma.TransactionClient, '$queryRaw'>, ids: string[]) {
  if (!ids.length) return (_id: string, slug: string) => hasQuantityOffer(slug);
  const rows = await tx.$queryRaw<{id: string; enabled: boolean}[]>`
    SELECT id, (to_jsonb(v)->>'quantityOffer')::boolean AS enabled
    FROM "ProductVariant" v
    WHERE id = ANY(${ids}::uuid[]) AND to_jsonb(v)->>'quantityOffer' IS NOT NULL`;
  const overrides = new Map(rows.map(row => [row.id, row.enabled]));
  return (id: string, slug: string) => overrides.get(id) ?? hasQuantityOffer(slug);
}
