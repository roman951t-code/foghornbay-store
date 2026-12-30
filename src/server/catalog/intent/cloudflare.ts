import 'server-only';
import {createHash} from 'node:crypto';
import {readdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import {unitVector, type Candidate, type Index} from './ranking';

export const model = '@cf/baai/bge-m3';
export const dimensions = 1024;
// Local calibration on the bilingual demo catalog. See scripts/intent/evaluation.ts.
export const cutoff = 0.52;
export const batchSize = 8;
export const dailyAttempts = 500;
export const batchAttempts = 48;
// A storefront query of 100 UTF-16 code units fits in 300 UTF-8 bytes.
const shortInputBytes = 300;
export const dayUTC = () => new Date().toISOString().slice(0, 10);
export const credentials = z.strictObject({
  account: z.string().regex(/^[a-f0-9]{32}$/i),
  token: z.string().regex(/^[A-Za-z0-9_.-]{30,256}$/)
});
export type Credentials = z.infer<typeof credentials>;
export class InferenceStop extends Error {}

const promptUsage = z.object({usage: z.object({prompt_tokens: z.number().int().nonnegative()})});
const responseSchema = z.object({
  data: z.array(z.object({
    index: z.number().int().min(0).max(batchSize - 1),
    embedding: z.array(z.number().finite()).length(dimensions)
  })).min(1).max(batchSize)
});

// Keep the original low slots for larger payloads. Short inputs use the high end first,
// then share any remaining low slots. Existing reservations still count after an update.
async function reserve(directory: string, day: string, short: boolean) {
  if (day !== dayUTC()) throw new InferenceStop('Review the Workers Free allocation for the current UTC day.');
  const occupied = new Set(await readdir(/* turbopackIgnore: true */ directory));
  if (occupied.has(day + '.paused')) throw new InferenceStop('Cloudflare refused the quota. Paused for this UTC day.');
  const limit = short ? dailyAttempts : batchAttempts;
  for (let i = 0; i < limit; i++) {
    const name = day + '.' + (short ? dailyAttempts - i : i + 1);
    if (occupied.has(name)) continue;
    // The snapshot only skips known slots. Exclusive creation arbitrates concurrent callers.
    try {
      await writeFile(join(/* turbopackIgnore: true */ directory, name), '', {flag: 'wx', mode: 0o600});
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new InferenceStop(short ? 'Daily local Workers AI request limit reached.' : 'Daily local Workers AI batch limit reached.');
}

export function cloudflare(input: Credentials, directory: string, day: string, send: typeof fetch = fetch,
  onUsage?: (tokens: number | null) => void) {
  return embeddingClient(input, {
    reserve: short => reserve(directory, day, short),
    pause: () => writeFile(join(/* turbopackIgnore: true */ directory, day + '.paused'), '', {mode: 0o600})
  }, send, onUsage);
}

export function embeddingClient(input: Credentials, budget: {
  reserve: (short: boolean) => Promise<void>; pause: () => Promise<void>
}, send: typeof fetch = fetch, onUsage?: (tokens: number | null) => void) {
  const config = credentials.safeParse(input);
  if (!config.success) throw new InferenceStop('Check the Account ID and scoped Workers AI token.');
  const {account, token} = config.data;
  return async (texts: string[], signal: AbortSignal) => {
    if (!texts.length || texts.length > batchSize || texts.some(text => !text.trim() || Buffer.byteLength(text) > 600)) {
      throw new InferenceStop('Invalid embedding batch size.');
    }
    signal.throwIfAborted();
    await budget.reserve(texts.length === 1 && Buffer.byteLength(texts[0]) <= shortInputBytes);
    signal.throwIfAborted();
    // Cloudflare's indexed embeddings endpoint lets us verify order without guessing.
    const response = await send('https://api.cloudflare.com/client/v4/accounts/' + account + '/ai/v1/embeddings', {
      method: 'POST', redirect: 'error', cache: 'no-store', signal,
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
      body: JSON.stringify({model, input: texts, encoding_format: 'float'})
    });
    if (!response.ok) {
      if (response.status === 429 || response.status === 402) {
        await budget.pause();
      }
      throw new InferenceStop('Cloudflare HTTP ' + response.status + '. No automatic retry.');
    }
    const body: unknown = await response.json();
    if (onUsage) {
      const usage = promptUsage.safeParse(body);
      onUsage(usage.success ? usage.data.usage.prompt_tokens : null);
    }
    const parsed = responseSchema.safeParse(body);
    if (!parsed.success || parsed.data.data.length !== texts.length) {
      throw new InferenceStop('Unexpected Cloudflare embedding response.');
    }
    return parsed.data.data.sort((a, b) => a.index - b.index).map((row, i) => {
      const normalized = unitVector(row.embedding, dimensions);
      if (row.index !== i || !normalized) throw new InferenceStop('Invalid embedding order or vector.');
      return normalized;
    });
  };
}

export function productText(product: Pick<Candidate, 'name' | 'category' | 'description'>) {
  return [product.name, product.category, product.description].join('\n');
}

export const contentKey = (text: string) => createHash('sha256').update(model + '\0' + text).digest('hex');
export const indexFile = (directory: string) => join(/* turbopackIgnore: true */ directory, 'bge-m3-v1.json');
export const catalogSchema = z.strictObject({
  model: z.literal(model),
  vectors: z.record(z.string().regex(/^[a-f0-9]{64}$/), z.array(z.number().finite()).length(dimensions))
});

export async function readCatalog(directory: string) {
  const json = await readFile(indexFile(directory), 'utf8');
  return catalogSchema.parse(JSON.parse(json)).vectors;
}

export function currentVectors(products: Candidate[], vectors: Record<string, number[]>) {
  const index: Index = new Map();
  for (const product of products) {
    const text = productText(product);
    const vector = unitVector(vectors[contentKey(text)], dimensions);
    if (vector) index.set(product.id, {text, vector});
  }
  return index;
}

// Only the local launcher supplies this environment. Never infer a project or day from the request.
export async function liveIndex(products: Candidate[], env: Record<string, string | undefined>) {
  const directory = env.STORE_AI_INDEX_DIRECTORY;
  const day = env.STORE_AI_CHECKED_UTC;
  const config = credentials.safeParse({account: env.STORE_AI_ACCOUNT_ID, token: env.STORE_AI_API_TOKEN});
  if (!directory || !config.success || day !== dayUTC()) return null;
  const index = currentVectors(products, await readCatalog(directory));
  if (!index.size) return null;
  const request = cloudflare(config.data, directory, day);
  return {index, encode: async (text: string, signal: AbortSignal) => (await request([text], signal))[0]};
}
