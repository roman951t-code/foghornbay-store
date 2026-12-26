import {rename, writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {loadHostedCatalog} from '../../prisma/seed/hosted';
import {batchSize, contentKey, currentVectors, cutoff, dimensions, indexFile, InferenceStop,
  model, productText, readCatalog, type cloudflare} from '../../src/server/catalog/intent/cloudflare';
import {rankProducts, type Candidate} from '../../src/server/catalog/intent/ranking';
import {evaluationBatches} from './evaluation';

type Encode = ReturnType<typeof cloudflare>;
const approved = '9dcc0c9b02af276cbcf9a5fa6e8b45a7d91e7a12e91e453b42efcafc94461556';

export async function publicCatalog() {
  const {data, digest} = await loadHostedCatalog();
  if (digest !== approved) throw new InferenceStop('Review changed public demo content before indexing.');
  const rows = (locale: 'en' | 'uk') => data.products.map(product => {
    const copy = data.translations[locale];
    const {name, description} = copy.products[product.slug];
    return {id: product.slug, name, description, category: copy.categories[product.category].name,
      skus: product.variants.map(v => v.sku)};
  });
  return {en: rows('en'), uk: rows('uk')};
}

export async function updateCatalog(directory: string, products: Candidate[], encode: Encode) {
  const texts = [...new Set(products.map(productText))];
  const previous = await readCatalog(directory).catch(error => {
    if (error.code === 'ENOENT') return {} as Record<string, number[]>;
    throw new InferenceStop('Unreadable local index. Inspect it before using more quota.');
  });
  const vectors: Record<string, number[]> = {};
  const changed: string[] = [];
  for (const text of texts) {
    const key = contentKey(text);
    if (previous[key]) vectors[key] = previous[key];
    else changed.push(text);
  }
  // Publish only a complete index. A failure leaves the previous snapshot usable.
  for (let i = 0; i < changed.length; i += batchSize) {
    const batch = changed.slice(i, i + batchSize);
    const result = await encode(batch, AbortSignal.timeout(20000));
    batch.forEach((text, j) => {vectors[contentKey(text)] = result[j];});
  }
  const file = indexFile(directory);
  const temporary = file + '.' + randomUUID();
  await writeFile(temporary, JSON.stringify({model, vectors}), {flag: 'wx', mode: 0o600});
  await rename(temporary, file);
  return {vectors, encoded: changed.length, reused: texts.length - changed.length};
}

export async function compare(catalog: Awaited<ReturnType<typeof publicCatalog>>, vectors: Record<string, number[]>,
  encode: Encode, extended = false) {
  const results: string[] = [];
  const indexes = {en: currentVectors(catalog.en, vectors), uk: currentVectors(catalog.uk, vectors)};
  for (const {label, cases, storefronts} of evaluationBatches(extended)) {
    const queries = await encode(cases.map(row => row.term), AbortSignal.timeout(20000));
    // Reuse each query vector on both storefronts in the extended comparison.
    for (const locale of storefronts) {
      const index = indexes[locale];
      for (const [i, {intent, term, targets, language}] of cases.entries()) {
        const {ids} = await rankProducts(catalog[locale], term, index, dimensions, async () => queries[i], 4500, cutoff);
        const top = ids.slice(0, 3);
        const pass = targets.length ? targets.some(id => top.includes(id)) : !ids.length;
        const peak = Math.max(...[...index.values()].map(({vector}) =>
          vector.reduce((sum, value, j) => sum + value * queries[i][j], 0)));
        const prefix = extended ? [label, language, locale] : [locale];
        results.push([...prefix, intent, pass ? 'HIT' : 'MISS', top.join(',') || 'empty',
          'peak', Number.isFinite(peak) ? peak.toFixed(3) : 'unavailable'].join(' '));
      }
    }
  }
  return results;
}
