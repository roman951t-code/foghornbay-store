import {createServer} from 'node:net';
import {once} from 'node:events';
import {Pool} from 'pg';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {prepareCatalog, StorePool, CatalogConnectionError} from '@/server/db/catalog-pool';
import {createDatabaseClient} from '@/server/db/factory';
import {storeSignal} from '@/server/diagnostics/store-signal';

vi.mock('server-only', () => ({}));
const url = assertLocalDatabase(process.env.DATABASE_URL, 'test');
const timeout = () => new Error('Connection terminated due to connection timeout');
const deny = (error: Error) => (callback: Parameters<Pool['connect']>[0]) =>
  callback(error, undefined, () => {});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('catalog connection recovery', () => {
  it('recovers before the one SQL dispatch through Prisma', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const db = createDatabaseClient(url);
    const acquire = vi.spyOn(Pool.prototype, 'connect').mockImplementationOnce(deny(timeout()));
    const query = vi.spyOn(Pool.prototype, 'query');
    try {
      const result = await prepareCatalog(async () => db.$queryRaw<{n: number}[]>`SELECT 1 AS n`);
      expect(result).toEqual([{n: 1}]);
      expect(acquire).toHaveBeenCalledTimes(2);
      expect(query).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledWith(JSON.stringify({event: 'store-availability', code: 'CATALOG_CONNECTION_RECOVERED'}));
    } finally { await db.$disconnect(); }
  });

  it('exhausts only one retry against a stalled loopback handshake and releases every slot', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let connections = 0;
    const server = createServer(socket => {
      connections++;
      socket.on('error', () => {}).resume();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Expected loopback address');
    const pool = new StorePool({host: '127.0.0.1', port: address.port, ssl: false, max: 1, connectionTimeoutMillis: 150});
    try {
      await expect(prepareCatalog(() => pool.query('SELECT 1'))).rejects.toBeInstanceOf(CatalogConnectionError);
      expect(connections).toBe(2);
      expect(pool.totalCount).toBe(0);
      expect(pool.waitingCount).toBe(0);
    } finally {
      await pool.end();
      server.close();
    }
  });

  it.each(['timeout exceeded when trying to connect', 'password authentication failed', 'invalid certificate'])(
    'does not retry pool saturation or configuration failures (%s)', async message => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const pool = new StorePool({connectionString: url});
      const acquire = vi.spyOn(Pool.prototype, 'connect').mockImplementation(deny(new Error(message)));
      try {
        await expect(prepareCatalog(() => pool.query('SELECT 1'))).rejects.toBeInstanceOf(CatalogConnectionError);
        expect(acquire).toHaveBeenCalledTimes(1);
      } finally { await pool.end(); }
    });

  it('never retries an ordinary call or replays work that already reached PostgreSQL', async () => {
    const pool = new StorePool({connectionString: url});
    const acquire = vi.spyOn(Pool.prototype, 'connect').mockImplementationOnce(deny(timeout()));
    try {
      await expect(pool.query('SELECT 1')).rejects.toThrow(timeout().message);
      expect(acquire).toHaveBeenCalledTimes(1);
      // A server exception with identical text comes after checkout.
      await expect(prepareCatalog(() => pool.query(
        "DO $$ BEGIN RAISE EXCEPTION 'Connection terminated due to connection timeout'; END $$"
      ))).rejects.toMatchObject({code: 'P0001'});
      expect(acquire).toHaveBeenCalledTimes(2);
    } finally { await pool.end(); }
  });

  it('shares one retry budget between discovery and scheduled publication', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const pool = new StorePool({connectionString: url});
    const acquire = vi.spyOn(Pool.prototype, 'connect').mockImplementationOnce(deny(timeout()));
    try {
      await expect(prepareCatalog(async () => {
        await pool.query('SELECT 1');
        acquire.mockImplementationOnce(deny(timeout()));
        return pool.query('SELECT 2');
      })).rejects.toBeInstanceOf(CatalogConnectionError);
      expect(acquire).toHaveBeenCalledTimes(3);
    } finally { await pool.end(); }
  });

  it('keeps concurrent requests independent', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const pool = new StorePool({connectionString: url});
    const acquire = vi.spyOn(Pool.prototype, 'connect').mockImplementation(deny(timeout()));
    try {
      const run = () => prepareCatalog(() => pool.query('SELECT 1'));
      const results = await Promise.allSettled([run(), run()]);
      expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
      expect(acquire).toHaveBeenCalledTimes(4);
    } finally { await pool.end(); }
  });

  it('bounds log volume and ignores a failed log sink', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => { throw Error('logging unavailable'); });
    vi.useFakeTimers();
    storeSignal('HOME_CONTENT_UNAVAILABLE');
    storeSignal('HOME_CONTENT_UNAVAILABLE');
    expect(log).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    storeSignal('HOME_CONTENT_UNAVAILABLE');
    expect(log).toHaveBeenCalledTimes(2);
  });
});

it('reports unexpected server failures without Sentry or visitor data, once per template per minute', async () => {
  const {onRequestError} = await import('@/instrumentation');
  vi.useFakeTimers();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubEnv('NEXT_RUNTIME', 'nodejs');
  vi.stubEnv('STORE_SENTRY_ENVIRONMENT', '');
  try {
    const report = (message: string) => onRequestError(new Error(message),
      {method: 'GET', path: '/p/private?query=detail', headers: {cookie: 'private'}},
      {routeType: 'render', routePath: '/[locale]/p/[slug]/page', routerKind: 'App Router', revalidateReason: undefined});
    await report('NEXT_NOT_FOUND');
    expect(log).not.toHaveBeenCalled();
    await report('private');
    await report('another private message');
    expect(log.mock.calls).toEqual([[JSON.stringify({event: 'store-availability', code: 'RENDER_FAILED', route: '/[locale]/p/[slug]'})]]);
    vi.advanceTimersByTime(60_000);
    await report('private');
    expect(log).toHaveBeenCalledTimes(2);
  } finally { vi.unstubAllEnvs(); }
});
