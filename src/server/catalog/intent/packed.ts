import 'server-only';
import {currentVectors, dimensions, InferenceStop, model} from './cloudflare';
import type {Candidate} from './ranking';
import catalog from './catalog.json';

// The server bundle holds only reviewed product vectors. Live text must still match its content key.
function unpack() {
  if (catalog.model !== model) throw new InferenceStop('Unexpected search model.');
  const vectors: Record<string, number[]> = {};
  for (const [key, packed] of Object.entries(catalog.vectors)) {
    const bytes = Buffer.from(packed, 'base64');
    if (bytes.length !== dimensions * 4) throw new InferenceStop('Invalid catalog vector.');
    vectors[key] = Array.from({length: dimensions}, (_, i) => bytes.readFloatLE(i * 4));
  }
  return vectors;
}

const vectors = unpack();

export function packedIndex(products: Candidate[]) {
  return currentVectors(products, vectors);
}
