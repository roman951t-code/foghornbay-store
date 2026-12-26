import 'server-only';
import {preferredType, tokens} from './signals';

export type Candidate = {id: string; name: string; description: string; category: string; skus: string[]};
type Vector = readonly number[];
type Entry = {text: string; vector: Vector};
export type Index = Map<string, Entry>;

export function unitVector(input: unknown, dimensions: number) {
  if (!Array.isArray(input) || input.length !== dimensions || !input.every(Number.isFinite)) return null;
  const length = Math.hypot(...input);
  if (!Number.isFinite(length) || !length) return null;
  return input.map(x => x / length);
}

// Replace the snapshot on refresh. Neither withdrawn rows nor stale text survive.
export function refreshIndex(previous: Index, products: Candidate[], dimensions: number, encode: (text: string) => Vector) {
  const current: Index = new Map();
  for (const product of products) {
    const text = [product.name, product.category, product.description].join('\n');
    const entry = previous.get(product.id);
    if (entry?.text === text) current.set(product.id, entry);
    else {
      const vector = unitVector(encode(text), dimensions);
      if (vector) current.set(product.id, {text, vector});
    }
  }
  return current;
}

export type QueryEncoder = (query: string, signal: AbortSignal) => Promise<unknown>;

async function encodeOnce(encode: QueryEncoder, query: string, dimensions: number, timeoutMs: number) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<null>(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(null); }, timeoutMs);
    });
    return unitVector(await Promise.race([encode(query, controller.signal), deadline]), dimensions);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function keywordScore(product: Candidate, term: string) {
  const name = product.name.toLowerCase();
  if (product.skus.some(sku => sku.toLowerCase() === term)) return 5;
  if (name === term) return 4;
  if (name.startsWith(term)) return 2;
  if (name.includes(term)) return 1;
  return (name + ' ' + product.description.toLowerCase()).includes(term) ? 0.5 : 0;
}

export async function rankProducts(products: Candidate[], query: string, index: Index, dimensions: number,
  encode?: QueryEncoder, timeoutMs = 1500, cutoff = 0.6) {
  const term = query.trim().toLowerCase();
  const matches = products.map(product => ({product, score: keywordScore(product, term)}));
  const exact = matches.some(match => match.score >= 4);
  const vector = !exact && index.size && encode ? await encodeOnce(encode, query, dimensions, timeoutMs) : null;
  if (vector) {
    const words = tokens(term);
    const preferred = preferredType(words);
    for (const match of matches) {
      const candidate = index.get(match.product.id)?.vector;
      if (!candidate) continue;
      const similarity = candidate.reduce((sum, value, i) => sum + value * vector[i], 0);
      // Context can rescue a near miss, never an unrelated vector or an unindexed row.
      const name = tokens(match.product.name);
      const support = preferred?.([...name, ...tokens(match.product.category)]) ? 0.12 : 0;
      if (similarity + support < cutoff) continue;
      const overlap = words.some(word => word.length >= 4 && name.includes(word));
      match.score += (similarity + support) * 1.5 + (overlap ? 0.1 : 0);
    }
  }
  const ranked = matches.filter(match => match.score > 0)
    .sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name, 'en') || a.product.id.localeCompare(b.product.id));
  return {ids: [...new Set(ranked.map(match => match.product.id))].slice(0, 6), fallback: !exact && !vector};
}
