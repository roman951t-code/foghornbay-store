import type {Money} from './pricing/money';

export type AttributeFacet = {attribute: string; name: string; value: string; label: string; count: number};
export type AttributeOption = Omit<AttributeFacet, 'count'>;
export type CardVariant = {
  id: string; sku: string; label: string | null; available: boolean;
  price: Money | null; regular: Money | null; quantityPrice?: Money;
};
export type CatalogProduct = {
  id: string; slug: string; name: string; price: Money | null; inStock: boolean;
  specs?: {code: string; name: string; label: string}[];
  categoryHref?: string; isNew?: boolean;
  images: {url: string; alt: string}[]; variants: CardVariant[];
  reviewCount: number; rating: number | null;
};
export type IntentResults = {
  fallback: boolean;
  products: (Pick<CatalogProduct, 'slug' | 'name' | 'inStock' | 'price'> & {image: string | null; range: boolean})[];
};
export type CatalogListing = {
  total: number; page: number; perPage: number; pages: number; valid: boolean;
  currency: Money['currency']; fxVersion: number | null;
  priceCeilingMinor: string | null;
  products: CatalogProduct[];
  attributeOptions: AttributeOption[];
  facets: {inStock: number; min: Money | null; max: Money | null; attributes: AttributeFacet[]};
};
export type DirectoryLink = {name: string; href: string; children: DirectoryLink[]};
export type CatalogParams = Record<string, string | string[] | undefined>;
// Game Night remains a campaign destination, outside the editorial navigation and rails.
export const campaignOnlyCollection = 'demo-game-night';
export const promotionalSelection = {promotional: '1', inStock: '1'} as const;
export type CatalogQuery = ReturnType<typeof parseCatalogQuery>;
export const maxSearchLength = 100;
export const minSuggestionLength = 2;
export const normalizeSearch = (value: string) => value.trim().slice(0, maxSearchLength).trimEnd();
export type SearchOption = {name: string; href: string};
type ProductSuggestion = SearchOption & {image: string | null; category: SearchOption | null};
export type SearchSuggestions = {products: ProductSuggestion[]; categories: SearchOption[]};
const code = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function positiveInteger(value: string | string[] | undefined, fallback: number, max: number) {
  if (typeof value !== 'string' || !/^\d+$/.test(value) || Number(value) < 1) return fallback;
  return Math.min(Number(value), max);
}

export function minorBound(value: string | string[] | undefined) {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^\d{1,17}(?:\.\d{1,2})?$/.test(value)) return undefined;
  const [whole, fraction = ''] = value.split('.');
  const minor = BigInt(whole + fraction.padEnd(2, '0'));
  return minor <= 9_223_372_036_854_775_807n ? minor : undefined;
}

export function parseCatalogQuery(params: CatalogParams) {
  const min = minorBound(params.min);
  const max = minorBound(params.max);
  let valid = min !== undefined && max !== undefined && !(min != null && max != null && min > max);
  const attributes: {code: string; values: string[]}[] = [];
  for (const [key, input] of Object.entries(params)) {
    if (!key.startsWith('attr.')) continue;
    const attribute = key.slice(5);
    const values = [...new Set(Array.isArray(input) ? input : [input ?? ''])];
    if (attributes.length >= 12 || attribute.length > 64 || !code.test(attribute) || !values.length || values.length > 20 ||
      values.some(value => value.length > 64 || !code.test(value))) { valid = false; break; }
    attributes.push({code: attribute, values});
  }
  const stock = params.inStock;
  if (Array.isArray(params.q) || Array.isArray(stock) || (stock !== undefined && !['0', '1', 'true', 'false', 'out'].includes(stock))) valid = false;
  const collection = params.collection;
  if (collection !== undefined && (typeof collection !== 'string' || collection.length > 100 || !code.test(collection))) valid = false;
  if (params.promotional !== undefined && params.promotional !== '1') valid = false;
  if (params.new !== undefined && params.new !== '1') valid = false;
  return {
    valid, min: min ?? null, max: max ?? null, attributes,
    collection: typeof collection === 'string' ? collection : undefined,
    promotional: params.promotional === '1',
    newArrivals: params.new === '1',
    search: typeof params.q === 'string' ? normalizeSearch(params.q) : '',
    outOfStock: stock === 'out',
    inStock: params.inStock === '1' || params.inStock === 'true',
    sort: params.sort === 'price-asc' || params.sort === 'price-desc' ? params.sort : 'newest' as const,
    page: positiveInteger(params.page, 1, 2_147_483_647), perPage: positiveInteger(params.perPage, 16, 50)
  };
}

export type CatalogBranch = {
  name: string;
  href: string;
  image: string | null;
  productCount: number;
  products: {name: string; href: string}[];
  children: CatalogBranch[];
};

// Keep public card props explicit. The offer comes from variants, never the aggregate price.
export function cardData(product: CatalogProduct): CardData {
  const {id, slug, name, inStock, isNew, categoryHref, images, variants, reviewCount, rating} = product;
  return {id, slug, name, inStock, ...(isNew && {isNew}), categoryHref,
    ...(product.specs?.length && {specs: product.specs}), images: images.slice(0, 3), variants, reviewCount, rating};
}

export type CardData = Omit<CatalogProduct, 'price'>;

export function cardOffer(product: Pick<CatalogProduct, 'inStock' | 'variants'>) {
  // The listing orders SKUs by net price. An unavailable SKU cannot advertise a lower buyable price.
  const offers = product.variants.filter(variant => variant.price && (variant.available || !product.inStock));
  const first = offers[0];
  const range = offers.some(offer => offer.price?.minor !== first?.price?.minor);
  // Mixed-variant cards show only one promotion next to the leading price.
  const quantityPrice = first?.regular ? undefined : offers.find(offer => offer.quantityPrice)?.quantityPrice;
  const quantityRange = quantityPrice && offers.some(offer => offer.quantityPrice?.minor !== quantityPrice.minor);
  return {first, range, quantityPrice, quantityRange};
}
