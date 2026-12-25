import 'server-only';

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
