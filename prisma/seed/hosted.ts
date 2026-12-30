import {createHash} from 'node:crypto';
import {lstat, readFile} from 'node:fs/promises';
import {z} from 'zod';
import type {PrismaClient} from '../../src/generated/prisma/client';
import {loadDemoCatalog, locales, mediaUrl, validateDemoCatalog, type DemoCatalog} from './fixtures';
import {seedCatalog} from './catalog';
import {storefrontExamples} from './storefront-examples';
import type {CatalogTarget} from './hosted-target';
import additions from '../fixtures/hosted/products.json';
import collections from '../fixtures/hosted/collections.json';
import uk from '../fixtures/hosted/catalog.uk.json';
import en from '../fixtures/hosted/catalog.en.json';
import sources from '../fixtures/hosted/media-sources.json';
import originals from '../fixtures/demo/media-sources.json';

const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
// These fixtures use baseline or progressive JPEG. Read the size from the start-of-frame
// segment, even for former photos with metadata segments ahead of it.
function dimensions(bytes: Buffer) {
  for (let i = 2; i + 9 < bytes.length && bytes[i] === 0xff;) {
    const type = bytes[i + 1];
    const size = bytes.readUInt16BE(i + 2);
    if (type === 0xda || size < 2 || i + 2 + size > bytes.length) break;
    if (type === 0xc0 || type === 0xc2) return {width: bytes.readUInt16BE(i + 7), height: bytes.readUInt16BE(i + 5)};
    i += 2 + size;
  }
  throw new Error('Unsupported catalog JPEG');
}

const manifest = z.array(z.strictObject({
  slug: z.string(), kind: z.enum(['main', 'detail', 'side', 'back']), url: z.string(),
  width: z.number().int().positive(), height: z.number().int().positive(),
  bytes: z.number().int().positive(), sha256: z.string().regex(/^[0-9a-f]{64}$/)
})).min(168).max(336);

function sameKeys(record: object, expected: string[]) {
  if (JSON.stringify(Object.keys(record).sort()) !== JSON.stringify([...expected].sort())) {
    throw new Error('Unexpected hosted catalog keys');
  }
}

// Always compose from a newly loaded local fixture. The performance generator still sees only its original templates.
async function composeHostedCatalog() {
  const base = await loadDemoCatalog();
  if (base.products.length !== 42 || additions.length !== 42) throw new Error('Unexpected model count');
  const original = new Set(base.products.flatMap(p => p.media.map(kind => mediaUrl(p.slug, kind))));
  const single = base.products.filter(p => p.media.length === 1);
  for (const locale of locales) {
    const copy = {uk, en}[locale];
    const target = base.translations[locale];
    const details: Record<string, string> = copy.details;
    sameKeys(details, single.map(p => p.slug));
    sameKeys(copy.products, additions.map(p => p.slug));
    for (const product of single) target.products[product.slug].alt.detail = details[product.slug];
    for (const [code, values] of Object.entries(copy.values)) {
      const current = target.attributes[code].values;
      if (Object.keys(values).some(value => Object.hasOwn(current, value))) throw new Error('Overlapping attribute values');
      Object.assign(current, values);
    }
    Object.assign(target.products, copy.products);
  }
  for (const product of single) product.media.push('detail');
  const members: Record<string, string[]> = collections;
  sameKeys(members, base.taxonomy.collections.map(c => c.slug));
  for (const collection of base.taxonomy.collections) collection.productSlugs.push(...members[collection.slug]);
  const data = validateDemoCatalog({...base, products: [...base.products, ...additions]}, 'hosted');
  return {data, original};
}

export function galleryFiles(data: DemoCatalog, original: Set<string>) {
  return data.products.flatMap(product => product.media.map(kind => {
    const local = mediaUrl(product.slug, kind);
    return {slug: product.slug, kind, url: original.has(local) ? local : local.replace('/demo-catalog/', '/hosted-catalog/')};
  }));
}

export async function verifyGalleryFiles(expected: ReturnType<typeof galleryFiles>, input: unknown) {
  const files = manifest.parse(input);
  if (files.length !== expected.length || new Set(files.map(f => f.sha256)).size !== files.length ||
      new Set(files.map(f => f.url)).size !== files.length) throw new Error('Missing or duplicate hosted photo');
  for (const [i, file] of files.entries()) {
    const {slug, kind, url} = expected[i];
    if (file.slug !== slug || file.kind !== kind || file.url !== url) throw new Error('Unexpected hosted photo order or path');
    const path = new URL('../../public' + url, import.meta.url);
    if (!(await lstat(path)).isFile()) throw new Error('Expected regular photo file');
    const bytes = await readFile(path);
    const size = dimensions(bytes);
    if (file.width !== size.width || file.height !== size.height) throw new Error('Unexpected photo dimensions');
    if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256 || bytes.readUInt16BE(0) !== 0xffd8 ||
        bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) throw new Error('Invalid hosted photo ' + url);
  }
  return files;
}

export async function loadHostedCatalog() {
  const {data: catalog, original} = await composeHostedCatalog();
  const {data, examples} = storefrontExamples(catalog);
  const expected = galleryFiles(data, original);
  const references = expected.filter(f => f.url.startsWith('/hosted-catalog/'));
  sameKeys(sources.photos, references.map(f => f.url.split('/').pop()!.slice(0, -4)));
  const bySlug = new Map(expected.filter(f => f.kind === 'main').map(f => [f.slug, f.url]));
  for (const {slug, kind, url} of references) {
    const key = url.split('/').pop()!.slice(0, -4) as keyof typeof sources.photos;
    const source = sources.photos[key];
    if ((kind === 'main' ? 'reference' in source : !('reference' in source) || source.reference !== bySlug.get(slug)) ||
        !('prompt' in source ? source.prompt : source.subject)?.trim()) throw new Error('Invalid photo provenance');
  }
  const files = await verifyGalleryFiles(expected, JSON.parse(await readFile(
    new URL('../fixtures/hosted/media.json', import.meta.url), 'utf8')));
  const digest = sha256(JSON.stringify({data, files, sources, originals, examples}));
  return {data, files, digest, examples};
}

export async function seedHostedCatalog(db: PrismaClient, target: CatalogTarget, reviewedDigest: string, adoptStock = false) {
  const {data, files, digest, examples} = await loadHostedCatalog();
  if (digest !== reviewedDigest) throw new Error('Hosted catalog approval does not match the current manifest');
  const urls = new Map(files.map(file => [mediaUrl(file.slug, file.kind), file.url]));
  return seedCatalog(db, data, {target, urls}, examples, adoptStock);
}
