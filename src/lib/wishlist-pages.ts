import type {CatalogQuery} from './catalog-query';

export const savedBatchSize = 200;

// A period separates public, stable product slugs without expanding when encoded.
// Leave room in the URL for the origin, locale and pagination parameters.
const maxSelectionLength = 1800;

export function wishlistSelections(slugs: string[]) {
  const groups: string[] = [];
  let batch: string[] = [];
  let length = 0;
  for (const slug of new Set(slugs)) {
    if (batch.length && (batch.length === savedBatchSize || length + 1 + slug.length > maxSelectionLength)) {
      groups.push(batch.join('.'));
      batch = [];
      length = 0;
    }
    length += (batch.length ? 1 : 0) + slug.length;
    batch.push(slug);
  }
  if (batch.length) groups.push(batch.join('.'));
  return groups;
}

export function parseWishlistSelection(value: unknown) {
  if (typeof value !== 'string' || value.length > maxSelectionLength) return [];
  const slugs = value.split('.');
  if (slugs.length > savedBatchSize || !slugs.every(slug => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))) return [];
  return [...new Set(slugs)];
}
export type SavedRank = {id: string; slug: string; created: string; price: string | null};

// Guest membership lives in the browser. Merge compact sort keys across batches before
// fetching one page of cards. Never apply page numbers separately to each batch.
export function guestWindow(ids: string[], rows: SavedRank[], requested: number, size: number, sort: CatalogQuery['sort']) {
  const published = new Set(rows.map(row => row.id));
  const unavailable = ids.filter(id => !published.has(id)).sort();
  const pages = Math.max(1, Math.ceil(ids.length / size));
  const page = Math.min(pages, Math.max(1, requested));
  const start = (page - 1) * size;
  const ordered = rows.toSorted((a, b) => {
    const newest = sort === 'newest';
    const left = newest ? a.created : a.price;
    const right = newest ? b.created : b.price;
    if (left === null && right !== null) return 1;
    if (right === null && left !== null) return -1;
    if (left !== null && right !== null && left !== right) {
      return (BigInt(left) < BigInt(right) ? -1 : 1) * (sort === 'price-asc' ? 1 : -1);
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return {page, pages, slugs: rows.map(row => row.slug).sort(),
    ids: ordered.map(row => row.id).concat(unavailable).slice(start, start + size)};
}
