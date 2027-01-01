import 'server-only';
import {createHmac} from 'node:crypto';
import {isIP} from 'node:net';
import {getContext} from '@netlify/functions';
import type {PrismaClient} from '@/generated/prisma/client';

type Database = Pick<PrismaClient, '$queryRaw'>;
export type Budget = readonly [string, string, number, number];
export type Denial = {code: 'RATE_LIMITED' | 'UNAVAILABLE'; retryAfter: number};

// Only the serverless request context identifies a hosted visitor. Never fall back to request headers.
export function networkIdentity() {
  const value = getContext().ip;
  if (isIP(value) === 4) return value;
  if (isIP(value) !== 6 || value.includes('%')) throw new Error('Client identity unavailable');
  const canonical = new URL('http://[' + value + ']').hostname.slice(1, -1);
  const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(canonical);
  if (!mapped) return canonical;
  return mapped.slice(1).flatMap(word => [parseInt(word, 16) >> 8, parseInt(word, 16) & 255]).join('.');
}

export const unavailable = {code: 'UNAVAILABLE', retryAfter: 5} as const;

export async function reserve(db: Database, secret: string, budgets: Budget[]): Promise<Denial | null> {
  try {
    const rules = budgets.map(([name, subject, capacity, seconds]) => ({
      key: createHmac('sha256', secret).update(JSON.stringify(['requests:v1', name, subject])).digest('hex'),
      seconds, capacity
    }));
    const [row] = await db.$queryRaw<{wait: number}[]>`SELECT reserve_requests(${JSON.stringify(rules)}::jsonb) AS wait`;
    if (!Number.isSafeInteger(row?.wait) || row.wait < 0) return unavailable;
    return row.wait ? {code: 'RATE_LIMITED', retryAfter: row.wait} : null;
  } catch {
    return unavailable;
  }
}

export function rejection(denial: Denial) {
  return Response.json({code: denial.code}, {status: denial.code === 'RATE_LIMITED' ? 429 : 503,
    headers: {'Retry-After': String(denial.retryAfter), 'Cache-Control': 'private, no-store'}});
}
