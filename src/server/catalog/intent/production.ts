import 'server-only';
import {createHmac} from 'node:crypto';
import type {PrismaClient} from '@/generated/prisma/client';
import {getServerEnv} from '@/env/server';
import {networkIdentity, reserve} from '@/server/limits/windows';
import {currentVectors, dimensions, embeddingClient, InferenceStop, model, type Credentials} from './cloudflare';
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

export function productionBudget(db: PrismaClient, secret: string, network: string) {
  const key = createHmac('sha256', secret).update('intent:provider-pause:v1').digest('hex');
  return {
    async reserve(short: boolean) {
      if (!short) throw new InferenceStop('Only single short queries are allowed.');
      const paused = await db.requestWindow.findUnique({where: {key}, select: {expiresAt: true}});
      if (paused && paused.expiresAt > Date.now()) throw new InferenceStop('Provider paused.');
      const denied = await reserve(db, secret, [
        ['intent-minute', network, 6, 60], ['intent-day', network, 40, 86400],
        ['intent-global-minute', 'production', 24, 60], ['intent-global-day', 'production', 500, 86400]
      ]);
      if (denied) throw new InferenceStop('Search capacity unavailable.');
    },
    async pause() {
      const midnight = new Date();
      midnight.setUTCHours(24, 0, 0, 0);
      const expiresAt = BigInt(midnight.getTime());
      const data = {expiresAt, deadlines: [expiresAt]};
      await db.requestWindow.upsert({where: {key}, create: {key, ...data}, update: data});
    }
  };
}

export function productionIndex(db: PrismaClient, products: Candidate[], access: Credentials) {
  const index = currentVectors(products, vectors);
  if (!index.size) return null;
  return {index, encode: async (text: string, signal: AbortSignal) => {
    const budget = productionBudget(db, getServerEnv().BETTER_AUTH_SECRET, networkIdentity());
    const request = embeddingClient(access, budget);
    return (await request([text], signal))[0];
  }};
}
