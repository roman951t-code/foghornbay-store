import {readFile} from 'node:fs/promises';
import {z} from 'zod';

export const locales = ['uk', 'en'] as const;
const key = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const sku = z.string().regex(/^FB-[A-Z0-9]+(?:-[A-Z0-9]+)*$/);
const copy = z.string().trim().min(1);
const segment = z.string().regex(/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u)
  .refine(value => value === value.normalize('NFC'), 'Category segment must be NFC');
const amount = z.number().int().min(0).max(2_147_483_647);
const selections = z.record(key, key);
const variant = z.strictObject({sku, options: selections, priceUsdCents: amount.positive(), initialStock: amount});
const product = z.strictObject({
  slug: key, category: key, attributes: selections, defaultSku: sku,
  variants: z.array(variant).min(1), media: z.array(z.enum(['main', 'detail', 'side', 'back'])).min(1).max(4)
});
const taxonomy = z.strictObject({
  categories: z.array(z.strictObject({key, parent: key.nullable(), requiredAttributes: z.array(key).optional()})).min(1),
  promotions: z.array(z.strictObject({
    slug: key.refine(value => value.startsWith('demo-')), collection: key, startsAt: z.iso.datetime(), endsAt: z.iso.datetime()
  }).refine(p => Date.parse(p.startsAt) < Date.parse(p.endsAt), 'Invalid promotion window')),
  collections: z.array(z.strictObject({
    slug: key.refine(value => value.startsWith('demo-'), 'Expected a reserved demo collection slug'),
    productSlugs: z.array(key).min(1)
  }))
});
const language = z.strictObject({
  categories: z.record(key, z.strictObject({name: copy, slug: segment})),
  attributes: z.record(key, z.strictObject({name: copy, values: z.record(key, copy)})),
  products: z.record(key, z.strictObject({name: copy, description: copy, alt: z.record(key, copy)})),
  promotions: z.record(key, z.strictObject({title: copy, description: copy, actionLabel: copy})),
  collections: z.record(key, z.strictObject({title: copy, description: copy}))
});
const catalog = z.strictObject({
  taxonomy, products: z.array(product).min(40).max(60), translations: z.strictObject({uk: language, en: language})
});
const hosted = catalog.extend({products: z.array(product).length(84)});
export type DemoCatalog = z.infer<typeof catalog>;
type Product = DemoCatalog['products'][number];

function unique(values: string[], label: string) {
  if (new Set(values).size !== values.length) throw new Error('Duplicate ' + label);
}

function sameKeys(actual: object, expected: string[], label: string) {
  if (Object.keys(actual).length !== expected.length || expected.some(k => !Object.hasOwn(actual, k))) {
    throw new Error('Incomplete or unexpected ' + label);
  }
}

function checkLocales(data: DemoCatalog) {
  const {categories, collections} = data.taxonomy;
  const attributes = data.translations.en.attributes;
  for (const locale of locales) {
    const text = data.translations[locale];
    sameKeys(text.categories, categories.map(c => c.key), locale + ' categories');
    sameKeys(text.collections, collections.map(c => c.slug), locale + ' collections');
    sameKeys(text.promotions, data.taxonomy.promotions.map(p => p.slug), locale + ' promotions');
    sameKeys(text.products, data.products.map(p => p.slug), locale + ' products');
    sameKeys(text.attributes, Object.keys(attributes), locale + ' attributes');
    for (const [code, attribute] of Object.entries(attributes)) {
      sameKeys(text.attributes[code].values, Object.keys(attribute.values), locale + ' values for ' + code);
    }
    unique(categories.map(c => JSON.stringify([c.parent, text.categories[c.key].slug])), locale + ' sibling segment');
    for (const p of data.products) sameKeys(text.products[p.slug].alt, p.media, locale + ' photo text for ' + p.slug);
  }
}

function checkProducts(data: DemoCatalog) {
  const attributes = data.translations.en.attributes;
  const required = new Map<string, string[]>();
  for (const c of data.taxonomy.categories) {
    if (c.parent !== null && !required.has(c.parent)) throw new Error('Expected parent before category ' + c.key);
    const inherited = c.parent === null ? [] : required.get(c.parent)!;
    const codes = [...inherited, ...(c.requiredAttributes ?? [])];
    if (codes.some(code => !Object.hasOwn(attributes, code))) throw new Error('Unknown required attribute for ' + c.key);
    required.set(c.key, codes);
  }
  for (const p of data.products) {
    const codes = required.get(p.category);
    if (!codes || !Object.keys(p.attributes).length || codes.some(code => !Object.hasOwn(p.attributes, code))) {
      throw new Error('Invalid category or missing required attribute for ' + p.slug);
    }
    for (const selection of [p.attributes, ...p.variants.map(v => v.options)]) {
      for (const [code, value] of Object.entries(selection)) {
        if (!Object.hasOwn(attributes[code]?.values ?? {}, value)) throw new Error('Unknown attribute value for ' + p.slug);
      }
    }
    if (!p.variants.some(v => v.sku === p.defaultSku)) throw new Error('Unknown default SKU for ' + p.slug);
    unique(p.variants.map(v => JSON.stringify(Object.entries(v.options).sort())), 'option combination for ' + p.slug);
    if (p.media[0] !== 'main') throw new Error('Missing primary photo for ' + p.slug);
    unique(p.media, 'photo for ' + p.slug);
  }
}

export function validateDemoCatalog(input: unknown, profile: 'demo' | 'hosted' = 'demo'): DemoCatalog {
  const data = (profile === 'hosted' ? hosted : catalog).parse(input);
  if (profile === 'hosted') {
    for (const p of data.products) {
      if (p.media.length < 2 || p.media.some((kind, i) => kind !== ['main', 'detail', 'side', 'back'][i])) {
        throw new Error('Invalid hosted gallery order for ' + p.slug);
      }
    }
    for (const locale of locales) {
      const products = Object.values(data.translations[locale].products);
      unique(products.map(p => p.name), locale + ' product name');
      unique(products.flatMap(p => Object.values(p.alt)), locale + ' photo text');
    }
  } else if (data.products.some(p => p.media.length > 2 || (p.media.length === 2 && p.media[1] !== 'detail'))) {
    throw new Error('Unexpected local gallery');
  }
  const slugs = data.products.map(p => p.slug);
  unique(slugs, 'product slug');
  unique(data.products.flatMap(p => p.variants.map(v => v.sku)), 'SKU');
  unique(data.taxonomy.categories.map(c => c.key), 'category key');
  unique(data.taxonomy.collections.map(c => c.slug), 'collection slug');
  unique(data.taxonomy.promotions.map(p => p.slug), 'promotion slug');
  for (const promotion of data.taxonomy.promotions) {
    if (!data.taxonomy.collections.some(c => c.slug === promotion.collection)) throw new Error('Unknown promotion collection');
  }
  for (const c of data.taxonomy.collections) {
    unique(c.productSlugs, 'membership of ' + c.slug);
    if (c.productSlugs.some(slug => !slugs.includes(slug))) throw new Error('Unknown product in ' + c.slug);
  }
  checkLocales(data);
  checkProducts(data);
  return data;
}

export function mediaUrl(slug: string, kind: Product['media'][number]) {
  return '/demo-catalog/' + slug + (kind === 'main' ? '' : '-' + kind) + '.jpg';
}

function readFixture(name: string): Promise<unknown> {
  return readFile(new URL('../fixtures/demo/' + name + '.json', import.meta.url), 'utf8').then(JSON.parse);
}

export async function loadDemoCatalog() {
  const [taxonomy, products, uk, en] = await Promise.all([
    readFixture('taxonomy'), readFixture('products'), readFixture('catalog.uk'), readFixture('catalog.en')
  ]);
  const data = validateDemoCatalog({taxonomy, products, translations: {uk, en}});
  const urls = data.products.flatMap(p => p.media.map(kind => mediaUrl(p.slug, kind)));
  unique(urls, 'public photo URL');
  await Promise.all(urls.map(async url => {
    const bytes = await readFile(new URL('../../public' + url, import.meta.url));
    if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) {
      throw new Error('Invalid JPEG asset ' + url);
    }
  }));
  return data;
}
