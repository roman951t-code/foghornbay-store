import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {observe} from './observe.mjs';
import {round, type Sample} from './metrics';

export type Job = {
  route: string; path: string; planKey?: string; body?: object; headers?: Record<string, string>;
};
export type Batch = (jobs: Job[]) => Promise<{sample: Sample; start: number; data: string; cookies: string[]}[]>;

export async function productionServer(url: string, run: (batch: Batch, traces: ReturnType<typeof observe>) => Promise<void>) {
  const active = new Map<string, Sample>();
  const traces = observe();
  const server = createServer();
  server.listen(0, 'localhost');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://localhost:' + address.port;
  Object.assign(process.env, {NEXT_RUNTIME: 'nodejs', DATABASE_URL: url, BETTER_AUTH_URL: origin, NEXT_PUBLIC_APP_URL: origin,
    BETTER_AUTH_SECRET: randomBytes(32).toString('hex'), EMAIL_PROVIDER: 'test', NEXT_TELEMETRY_DISABLED: '1'});
  const start = performance.now();
  let app: ReturnType<typeof import('next').default> | undefined;
  try {
    const {default: next} = await import('next');
    app = next({dev: false, hostname: 'localhost', port: address.port});
    await app.prepare();
    const handle = app.getRequestHandler();
    server.on('request', (req, res) => {
      const sample = active.get(String(req.headers['x-local-sample']));
      if (!sample) return res.writeHead(404).end();
      delete req.headers['x-local-sample'];
      return traces.context.run(sample, () => handle(req, res));
    });
    console.log('Startup ms', round(performance.now() - start));
    const signal = AbortSignal.timeout(120_000);
    const trafficStart = performance.now();
    let nextStart = 0;
    const dispatch = async ({route, path, body, headers, planKey}: Job) => {
      const key = randomUUID();
      const sample: Sample = {route, planKey, ms: 0, status: 0, statements: 0, reads: 0, transactions: 0,
        waits: [], peak: 0, errors: [], bytes: 0, bodyBytes: 0};
      assert.equal(new URL(path, origin).origin, origin);
      active.set(key, sample);
      try {
        const start = performance.now();
        const response = await fetch(origin + path, {
          headers: {origin, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers, 'x-local-sample': key},
          method: body ? 'POST' : 'GET', body: JSON.stringify(body), redirect: 'error', signal
        });
        const data = await response.text();
        sample.ms = performance.now() - start;
        sample.status = response.status;
        if (route === 'category' || route === 'filter') {
          assert.equal(response.headers.get('x-robots-tag'), 'noindex, follow');
          assert.ok(response.headers.has('content-security-policy'));
        }
        sample.bodyBytes = Buffer.byteLength(data);
        return {sample, data, start, cookies: response.headers.getSetCookie()};
      } finally {
        active.delete(key);
      }
    };
    await run(async jobs => {
      assert.ok(jobs.length > 0 && jobs.length <= 5 && !active.size);
      while (performance.now() < nextStart) await wait(Math.ceil(nextStart - performance.now()), undefined, {signal});
      signal.throwIfAborted();
      const replies = jobs.map(dispatch);
      // Space bursts from the last dispatch, even when the event loop is busy.
      nextStart = performance.now() + 1005;
      return Promise.all(replies);
    }, traces);
    signal.throwIfAborted();
    console.log('Traffic ms', round(performance.now() - trafficStart));
  } finally {
    server.close();
    server.closeAllConnections();
    try {await app?.close();} finally {await traces.close();}
  }
}
