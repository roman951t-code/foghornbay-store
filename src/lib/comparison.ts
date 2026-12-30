import type {CatalogProduct} from './catalog-query';
import {minorUnits} from './pricing/money';

export type ComparisonItem = Pick<CatalogProduct, 'slug' | 'name' | 'inStock' | 'price' | 'rating' | 'reviewCount'> & {
  image: string | null;
  range: boolean;
  category: string;
  description: string;
  specs: NonNullable<CatalogProduct['specs']>;
  // Null signals a missing or outdated embedding. An empty list means no close match.
  matches: string[] | null;
};

export function compareProducts(left: ComparisonItem, right: ComparisonItem) {
  const a = left.price;
  const b = right.price;
  const delta = a && b && a.currency === b.currency && left.inStock && right.inStock
    ? minorUnits(a) - minorUnits(b) : null;
  const difference = delta === null || !a ? null : {
    amount: {minor: String(delta < 0n ? -delta : delta), currency: a.currency},
    cheaper: delta === 0n ? null : delta < 0n ? left : right
  };
  const names = new Map([...left.specs, ...right.specs].map(spec => [spec.code, spec.name]));
  const rows = Array.from(names, ([code, name]) => {
    const values = [left, right].map(product => product.specs.find(spec => spec.code === code)?.label);
    return {code, name, values, same: values[0] === values[1]};
  });
  const match = !left.matches || !right.matches ? 'unindexed'
    : left.matches[0] === right.slug && right.matches[0] === left.slug ? 'closest'
    : left.matches.includes(right.slug) || right.matches.includes(left.slug) ? 'related' : 'distant';
  return {match, difference, rows};
}
