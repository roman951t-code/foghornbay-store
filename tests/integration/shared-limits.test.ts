import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {temporaryDatabase} from './temporary-database';
import {previewOrigin as origin, productionOrigin} from '@/env/origins';
import {parseServerEnv} from '@/env/schema';
import type {DeliverCode} from '@/server/auth/delivery';

vi.mock('server-only', () => ({}));
vi.mock('@netlify/functions', () => ({getContext: () => ({ip})}));
vi.mock('@/env/runtime', () => ({deployment: {stage: 'preview', origin}}));
vi.mock('@/server/db', () => ({getDatabase: () => db}));
const storage = temporaryDatabase(assertLocalDatabase(process.env.TEST_DATABASE_URL, 'test'));
const db = storage.db;
const second = storage.worker();
const env = parseServerEnv({...process.env, BETTER_AUTH_URL: origin, GOOGLE_CLIENT_ID: 'fixture', GOOGLE_CLIENT_SECRET: 'fixture'});
vi.mock('@/env/server', () => ({getServerEnv: () => env}));
const {createHostedAuth} = await import('@/server/auth/create-auth');
const {admitAuth} = await import('@/server/limits/auth');
const {networkIdentity, reserve} = await import('@/server/limits/windows');
const {budgets} = await import('@/server/diagnostics/deliver');
const {checkLimit, perMinute} = await import('@/server/limits/store');
const {GET: search} = await import('@/app/api/catalog/search/route');
const {GET: tree} = await import('@/app/api/catalog/tree/route');
const {GET: health} = await import('@/app/api/health/route');
const outbox = vi.fn<DeliverCode>(async () => {});
const handlers = [db, second].map(worker => createHostedAuth(worker, env, outbox).handler);
let ip = '';
beforeAll(() => storage.migrate(), 30_000);
beforeEach(async () => {
  await db.requestWindow.deleteMany();
  outbox.mockClear();
  ip = '192.0.2.5';
});
afterAll(async () => {await second.$disconnect(); await storage.close();});

const send = 'email-otp/send-verification-otp';
const reset = 'email-otp/request-password-reset';
// Test the per-client and per-recipient ceilings independently of the smaller Preview sender budget.
const production = {...env, BETTER_AUTH_URL: productionOrigin};
const productionHandler = createHostedAuth(second, production, outbox).handler;
function request(path: string, email: string, host = origin as string) {
  const data = path === send ? {email, type: 'sign-in'} : path === reset ? {email} :
    {name: 'Demo', email, password: 'example-password'};
  return new Request(host + '/api/auth/' + path, {method: 'POST', body: JSON.stringify(data),
    headers: {origin: host, 'content-type': 'application/json', 'x-forwarded-for': randomUUID()}});
}
async function limited(response: Response) {
  expect(response.status).toBe(429);
  expect(response.headers.get('retry-after')).toMatch(/^[1-9]\d*$/);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.json()).toEqual({code: 'RATE_LIMITED'});
}

describe('shared admission', () => {
  it('caps Sentry attempts across pools by environment and suppresses the same route and code for a minute', async () => {
    const attempts = (stage: 'preview' | 'production', i: number, worker = db) =>
      reserve(worker, env.BETTER_AUTH_SECRET, budgets(stage, {code: 'RENDER_FAILED', route: '/fixture/' + i}));
    for (const [stage, limit] of [['preview', 10], ['production', 50]] as const) {
      const pair = await Promise.all([attempts(stage, 0), attempts(stage, 0, second)]);
      expect(pair.filter(r => r === null)).toHaveLength(1);
      expect(pair.find(Boolean)?.retryAfter).toBeLessThanOrEqual(60);
      for (let i = 1; i < limit; i++) expect(await attempts(stage, i)).toBeNull();
      expect((await attempts(stage, limit, second))?.retryAfter).toBeGreaterThan(86300);
    }
  });

  it('allows exactly the budget across two pools and rolls back the other reservations', async () => {
    const results = await Promise.all(Array.from({length: 24}, (_, i) => reserve(i % 2 ? second : db, env.BETTER_AUTH_SECRET,
      [['client', 'same', 5, 60], ['other', String(i), 1, 60]])));
    expect(results.filter(r => !r)).toHaveLength(5);
    expect(results.filter(r => r?.code === 'RATE_LIMITED')).toHaveLength(19);
    expect(await db.requestWindow.count()).toBe(6);
    expect((await db.requestWindow.findMany()).every(row => /^[a-f0-9]{64}$/.test(row.key))).toBe(true);
    await db.requestWindow.updateMany({data: {deadlines: [0n], expiresAt: 0n}});
    expect(await reserve(second, env.BETTER_AUTH_SECRET, [['client', 'same', 5, 60]])).toBeNull();
    expect(await db.requestWindow.count()).toBe(1);
  });

  it('charges registration, resend, sign-in and reset to one normalized address before any rejected write', async () => {
    const email = 'combined@example.test';
    expect((await handlers[0](request('sign-up/email', email))).status).toBe(200);
    expect(outbox).toHaveBeenCalledOnce();
    const responses = await Promise.all([send, reset, send, reset, send].map((path, i) =>
      handlers[i % 2](request(path, i % 2 ? email : email.toUpperCase()))));
    expect(responses.filter(r => r.status === 429)).toHaveLength(3);
    expect(responses.filter(r => r.ok)).toHaveLength(2);
    expect(outbox).toHaveBeenCalledTimes(3);
    const previous = await db.verification.findMany({orderBy: {id: 'asc'}});
    ip = '192.0.2.6';
    await limited(await handlers[1](request('sign-up/email', email)));
    expect(await db.verification.findMany({orderBy: {id: 'asc'}})).toEqual(previous);
    expect(outbox).toHaveBeenCalledTimes(3);
    expect((await handlers[0](request(send, 'other@example.test'))).ok).toBe(true);
  });

  it.each(['en', 'uk'])('preserves a %s sign-in challenge across a refused resend and a worker change', async locale => {
    const email = 'resume-' + locale + '@example.test';
    // Reserve two earlier attempts without delivering anything. Only the third request creates a code.
    for (const worker of [db, second]) {
      expect(await admitAuth(worker, env, request(reset, email))).toBeInstanceOf(Request);
    }
    const start = request(send, email);
    start.headers.set('x-store-locale', locale);
    const issued = await handlers[0](start);
    expect(issued.status).toBe(200);
    expect(outbox.mock.calls.length).toBe(1);
    const [message] = outbox.mock.calls[0];
    expect(message.channel === 'email' && message.locale === locale && message.purpose === 'sign-in').toBe(true);
    expect((await issued.text()).includes(message.code)).toBe(false);
    ip = '192.0.2.76';
    const denied = await handlers[1](request(send, email.toUpperCase()));
    expect(denied.headers.has('set-cookie')).toBe(false);
    expect(Number(denied.headers.get('retry-after'))).toBeLessThanOrEqual(900);
    await limited(denied);
    expect(outbox.mock.calls.length).toBe(1);
    expect(await db.user.count({where: {email}})).toBe(0);
    const confirm = () => new Request(origin + '/api/auth/sign-in/email-otp', {
      method: 'POST', headers: {origin, 'content-type': 'application/json', 'x-store-locale': locale},
      body: JSON.stringify({email, otp: message.code})
    });
    const accepted = await handlers[1](confirm());
    expect(accepted.status).toBe(200);
    expect(accepted.headers.get('cache-control')).toBe('private, no-store');
    expect(accepted.headers.has('set-cookie')).toBe(true);
    expect(await accepted.json()).toEqual({status: true});
    const replay = await handlers[0](confirm());
    expect(replay.status).toBe(400);
    expect(replay.headers.has('set-cookie')).toBe(false);
    expect(await db.session.count({where: {user: {email}}})).toBe(1);
  });

  it('keeps the sender reservation across network changes and reports no account information', async () => {
    for (let i = 0; i < 5; i++) {
      ip = '192.0.2.' + (i + 1);
      expect((await handlers[i % 2](request(send, 'recipient-' + i + '@example.test'))).ok).toBe(true);
    }
    ip = '192.0.2.99';
    const email = 'not-created@example.test';
    await limited(await handlers[1](request('sign-up/email', email)));
    await limited(await handlers[0](request(reset, email)));
    expect(await db.user.count({where: {email}})).toBe(0);
    expect(outbox).toHaveBeenCalledTimes(5);
  });

  it('shares the client budget across send paths even if forwarded values change', async () => {
    const paths = [send, reset, 'sign-up/email'];
    for (let i = 0; i < 9; i++) {
      expect(await admitAuth(db, production, request(paths[i % 3], i + '@example.test', productionOrigin))).toBeInstanceOf(Request);
    }
    // Simulate the short per-path windows expiring while the 15-minute window is still active.
    await db.$executeRaw`UPDATE "RequestWindow" SET "deadlines" = ARRAY[0::bigint], "expiresAt" = 0
      WHERE "expiresAt" < extract(epoch FROM now()) * 1000 + 120000`;
    expect(await admitAuth(db, production, request(send, 'tenth@example.test', productionOrigin))).toBeInstanceOf(Request);
    await limited(await productionHandler(request(reset, 'eleventh@example.test', productionOrigin)));
    expect(outbox).not.toHaveBeenCalled();
  });

  it('enforces the Production and Preview allocations over the longest month', async () => {
    for (const [host, daily, monthly] of [[origin, 5, 150], [productionOrigin, 60, 1800]] as const) {
      await db.requestWindow.deleteMany();
      const settings = {...env, BETTER_AUTH_URL: host};
      const admit = () => admitAuth(db, settings, request(send, 'window@example.test', host));
      expect(await admit()).toBeInstanceOf(Request);
      const [month, day] = await db.requestWindow.findMany({orderBy: {expiresAt: 'desc'}, take: 2});
      // The sender and recipient both have day windows. Fill only the longest one here.
      expect(month.expiresAt).toBeGreaterThan(day.expiresAt);
      await db.requestWindow.update({where: {key: month.key}, data: {deadlines: Array(monthly).fill(month.expiresAt)}});
      const denied = await admit();
      expect(denied).toBeInstanceOf(Response);
      await limited(denied as Response);
      expect(Number((denied as Response).headers.get('retry-after'))).toBeGreaterThan(30 * 86400);
      await db.requestWindow.deleteMany();
      for (let i = 0; i < daily; i++) {
        ip = '192.0.2.' + (i + 1);
        expect(await admitAuth(db, settings, request(send, i + '@example.test', host))).toBeInstanceOf(Request);
      }
      ip = '192.0.2.155';
      await limited(await admit() as Response);
    }
  });

  it('stops the seventh daily request to one recipient after its short windows expire', async () => {
    const email = 'daily@example.test';
    for (let batch = 0; batch < 2; batch++) {
      for (let i = 0; i < 3; i++) {
        expect(await admitAuth(db, production, request(send, email, productionOrigin))).toBeInstanceOf(Request);
      }
      await db.$executeRaw`UPDATE "RequestWindow" SET "deadlines" = ARRAY[0::bigint], "expiresAt" = 0
        WHERE "expiresAt" < extract(epoch FROM now()) * 1000 + 1000000`;
    }
    ip = '192.0.2.32';
    const denied = await productionHandler(request(reset, email.toUpperCase(), productionOrigin));
    await limited(denied);
    expect(Number(denied.headers.get('retry-after'))).toBeGreaterThan(86000);
    expect(outbox).not.toHaveBeenCalled();
  });

  it.each([['sign-in/social', 3], ['sign-in/email', 3], ['sign-in/email-otp', 3],
    ['demo/request-code', 6], ['demo/confirm-code', 18]] as const)('coordinates %s across workers', async (path, max) => {
    const start = () => request(path, 'budget@example.test');
    for (let i = 0; i < max; i++) expect(await admitAuth(i % 2 ? second : db, env, start())).toBeInstanceOf(Request);
    await limited(await admitAuth(second, env, start()) as Response);
    ip = '192.0.2.16';
    expect(await admitAuth(db, env, start())).toBeInstanceOf(Request);
  });

  it('accepts exactly 8 KiB of JSON with a multibyte character and rejects the next byte', async () => {
    const json = JSON.stringify({name: 'é'});
    const filled = json.padEnd(8192 - (Buffer.byteLength(json) - json.length));
    const attempt = (body: string) => admitAuth(db, env, new Request(origin + '/api/auth/sign-out', {
      method: 'POST', headers: {origin, 'content-type': 'application/json'}, body
    }));
    expect(await attempt(filled)).toBeInstanceOf(Request);
    expect((await attempt(filled + ' ') as Response).status).toBe(413);
  });

  it('bounds streamed requests before sending or creating customers', async () => {
    const data = 'x'.repeat(8193);
    const stream = new ReadableStream({start(controller) {
      controller.enqueue(Buffer.from(data.slice(0, 8192)));
      controller.enqueue(Buffer.from('x'));
      controller.close();
    }});
    const response = await handlers[0](new Request(origin + '/api/auth/' + send, {method: 'POST', duplex: 'half',
      headers: {origin, 'content-type': 'application/json'}, body: stream} as RequestInit));
    expect(response.status).toBe(413);
    expect(outbox).not.toHaveBeenCalled();
    expect(await db.requestWindow.count()).toBe(0);
  });

  it('uses only the Netlify context and rejects missing identity or failed persistence before work', async () => {
    ip = '::ffff:192.0.2.5';
    expect(networkIdentity()).toBe('192.0.2.5');
    ip = '';
    expect((await handlers[0](request(send, 'unknown@example.test'))).status).toBe(503);
    ip = '192.0.2.1';
    const unavailable = vi.spyOn(db, '$queryRaw').mockRejectedValueOnce(new Error('Counter unavailable'));
    try {
      const response = await handlers[0](request('sign-up/email', 'busy@example.test'));
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('5');
      expect(await db.user.count({where: {email: 'busy@example.test'}})).toBe(0);
      expect(outbox).not.toHaveBeenCalled();
    } finally {unavailable.mockRestore();}
  });

  it('isolates route windows, workers and other visitors sharing the application', async () => {
    for (const op of ['health','tree','search'] as const) {
      for (let i = 0; i < perMinute[op]; i++) expect(await checkLimit(op)).toBeNull();
    }
    await limited(await health());
    await limited(await tree(new Request(origin + '/api/catalog/tree?locale=en')));
    await limited(await search(new Request(origin + '/api/catalog/search?locale=en&q=store')));
    ip = '192.0.2.8';
    expect((await health()).status).toBe(200);
  });

  it('bounds a real lock wait on the health counter and recovers after release', async () => {
    const {GET: live} = await import('@/app/api/live/route');
    const first = await health();
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toContain('no-store');
    expect(await first.json()).toEqual({status: 'ok', database: 'ready'});
    await second.$transaction(async tx => {
      await tx.$executeRaw`LOCK TABLE "RequestWindow" IN ACCESS EXCLUSIVE MODE`;
      const started = performance.now();
      const failure = await health();
      expect(performance.now() - started).toBeLessThan(4000);
      expect(failure.status).toBe(503);
      expect(failure.headers.get('cache-control')).toContain('no-store');
      expect(failure.headers.get('retry-after')).toBe('5');
      expect(await failure.json()).toEqual({code: 'UNAVAILABLE'});
      expect(await live().json()).toEqual({status: 'ok'});
    });
    const recovered = await health();
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toEqual({status: 'ok', database: 'ready'});
  });
});
