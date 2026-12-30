import {createHash} from 'node:crypto';
import {parseEnvelope, SDK_VERSION} from '@sentry/core';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {previewOrigin as origin} from '@/env/origins';
import {diagnosticsProfile} from '@/server/diagnostics/profile';
import {classify} from '@/server/diagnostics/failure';
import {onRequestError} from '@/instrumentation';

vi.mock('server-only', () => ({}));
vi.mock('@/env/runtime', () => ({deployment: {stage: 'preview', origin}}));
vi.mock('@/env/server', () => ({getServerEnv: () => ({BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: 'fixture'})}));
vi.mock('@/server/db', () => ({getDatabase: () => ({})}));
vi.mock('@/server/limits/windows', () => ({reserve: admission}));
vi.mock('@/server/limits/store', () => ({checkLimit: async () => null}));
vi.mock('@/server/auth/store-session', () => ({
  readStoreAuth: async () => ({session: {status: 'authenticated', user: {id: 'private-owner'}}})
}));
vi.mock('@/server/auth', () => ({getAuth: () => ({handler: auth})}));
vi.mock('@netlify/functions', () => ({getContext: () => ({waitUntil: (work: Promise<void>) => jobs.push(work)})}));
vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs/promises')>(), readFile: readChunk
}));

const jobs: Promise<void>[] = [];
const admission = vi.fn();
const auth = vi.fn();
const readChunk = vi.fn();
const send = vi.fn<typeof fetch>();
const {reportFailure} = await import('@/server/diagnostics/report');
const {checkoutPost} = await import('@/server/checkout/http');
const {POST} = await import('@/app/api/auth/[...all]/route');

const stage = {stage: 'preview', origin} as const;
const release = 'b'.repeat(40);
const project = 'o123.ingest.us.sentry.io/456';
const settings = {
  NODE_ENV: 'production', NEXT_RUNTIME: 'nodejs', STORE_BUILD_COMMIT: release, STORE_SENTRY_ENVIRONMENT: 'preview',
  STORE_SENTRY_PROJECT: project, STORE_SENTRY_DSN: 'https://' + 'a'.repeat(32) + '@' + project
};
const route = '/[locale]/p/[slug]';
let clock = Date.now();

beforeEach(() => {
  for (const [key, value] of Object.entries(settings)) vi.stubEnv(key, value);
  vi.stubEnv('CI', undefined);
  vi.stubEnv('COMMIT_REF', undefined);
  vi.stubGlobal('fetch', send);
  vi.setSystemTime(clock += 2 * 86400_000);
  admission.mockResolvedValue(null);
  send.mockResolvedValue(new Response(null, {status: 200}));
});
afterEach(async () => {
  await Promise.all(jobs.splice(0));
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function records(index = 0) {
  return String(send.mock.calls[index][1]?.body).split('\n').map(row => JSON.parse(row));
}

describe('server diagnostics', () => {
  it('requires a reviewed destination, deployed build, explicit opt-in and matching stage', () => {
    expect(diagnosticsProfile(null, release, settings)).toBeNull();
    for (const revision of ['', 'main', 'x'.repeat(40), undefined]) {
      expect(diagnosticsProfile(stage, revision, settings)).toBeNull();
    }
    for (const patch of [
      {NODE_ENV: 'test'}, {NODE_ENV: 'development'}, {CI: 'true'}, {COMMIT_REF: 'a'.repeat(40)},
      {STORE_SENTRY_ENVIRONMENT: ''}, {STORE_SENTRY_ENVIRONMENT: 'production'}, {STORE_SENTRY_PROJECT: project + '7'},
      {STORE_SENTRY_DSN: undefined}, {STORE_SENTRY_DSN: settings.STORE_SENTRY_DSN + '?private'},
      {STORE_SENTRY_DSN: settings.STORE_SENTRY_DSN.replace('https:', 'http:')},
      {STORE_SENTRY_DSN: settings.STORE_SENTRY_DSN.replace('sentry.io', 'sentry.io.invalid')}
    ]) expect(diagnosticsProfile(stage, release, {...settings, ...patch})).toBeNull();
    expect(diagnosticsProfile({...stage, stage: 'production'}, release,
      {...settings, STORE_SENTRY_ENVIRONMENT: 'production'})?.environment).toBe('production');
    vi.stubEnv('STORE_SENTRY_ENVIRONMENT', '');
    reportFailure('render', route);
    vi.stubEnv('STORE_SENTRY_ENVIRONMENT', 'preview');
    vi.stubEnv('NEXT_RUNTIME', 'edge');
    reportFailure('render', route);
    expect(jobs).toHaveLength(0);
    expect(admission).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('excludes expected control flow and substitutes unknown routes', () => {
    for (const error of [
      new Error('OUT_OF_STOCK'), new Error('RATE_LIMITED'), new Error('Cart session changed'),
      Object.assign(new Error(), {name: 'ZodError'}), new DOMException('private', 'AbortError'),
      Object.assign(new Error(), {digest: 'NEXT_REDIRECT;replace;/private;307;'}),
      Object.assign(new Error(), {digest: 'NEXT_HTTP_ERROR_FALLBACK;404'})
    ]) reportFailure('action', route, error);
    expect(jobs).toHaveLength(0);
    expect(classify('action', '/[locale]/cabinet/page', null)).toEqual({code: 'ACTION_FAILED', route: '/[locale]/cabinet'});
    expect(classify('route', '/api/auth/[...all]/route', null)?.code).toBe('AUTH_REGRESSION');
    expect(classify('render', '/en/p/private?token=private', null)?.route).toBe('/[unknown]');
  });

  it('rebuilds the full envelope from constants, excluding nested context, request fields and raw frames', async () => {
    const chunk = 'generated(code)';
    readChunk.mockResolvedValueOnce(Buffer.from(chunk));
    const error = Object.assign(new Error('private SQL and contact', {cause: new Error('private callback')}), {
      stack: 'Error: private\n    at private (/private/build/.next/server/chunks/ssr/src_0123456789abc._.js:1:4)',
      user: {email: 'private@example.test', ip: '192.0.2.1'}, request: {data: {otp: '123456', address: 'private'}},
      extra: {orderId: 'private', checkout: ['private']}, breadcrumbs: [{message: 'private'}],
      tags: {release: 'private'}, contexts: {trace: {trace_id: 'private'}}
    });
    await onRequestError(error, {method: 'GET', path: '/p/private?code=private',
      headers: {cookie: 'private', authorization: 'private', 'idempotency-key': 'private'}},
    {routeType: 'render', routePath: route, routerKind: 'App Router', revalidateReason: undefined});
    reportFailure('render', route, error);
    await Promise.all(jobs);
    expect(send).toHaveBeenCalledOnce();
    expect(admission).toHaveBeenCalledOnce();
    const [url, options] = send.mock.calls[0];
    expect(url).toBe('https://o123.ingest.us.sentry.io/api/456/envelope/');
    expect(options).toMatchObject({credentials: 'omit', redirect: 'error', cache: 'no-store', method: 'POST'});
    expect(Object.keys(options!.headers!)).toEqual(['Content-Type', 'X-Sentry-Auth']);
    const code = 'RENDER_FAILED';
    const alias = 'module-' + createHash('sha256').update(chunk).digest('hex').slice(0, 24) + '.js';
    const rows = records();
    const sdk = {name: 'sentry.javascript.core', version: SDK_VERSION, settings: {infer_ip: 'never'}};
    const text = (value: string) => ({type: 'string', value});
    expect(parseEnvelope(String(options!.body))).toEqual([rows[0], [[rows[1], rows[2]], [rows[3], rows[4]]]]);
    expect(rows).toEqual([
      {event_id: expect.stringMatching(/^[0-9a-f]{32}$/), sent_at: expect.any(String)}, {type: 'event'},
      {event_id: rows[0].event_id, timestamp: clock / 1000, level: 'error', platform: 'node', sdk,
        environment: 'preview', release, tags: {code, route}, fingerprint: ['preview', route, code],
        exception: {values: [{type: code, stacktrace: {frames: [{filename: alias, lineno: 1, colno: 4}]}}]}},
      {type: 'log', item_count: 1, content_type: 'application/vnd.sentry.items.log+json'},
      {version: 2, ingest_settings: {infer_ip: 'never', infer_user_agent: 'never'}, items: [{
        timestamp: clock / 1000, trace_id: rows[0].event_id, level: 'error', severity_number: 17, body: code,
        attributes: {
          'sentry.environment': text('preview'), 'sentry.release': text(release),
          'sentry.sdk.name': text(sdk.name), 'sentry.sdk.version': text(SDK_VERSION),
          'sentry.is_localhost': {type: 'boolean', value: false}, route: text(route), code: text(code)
        }
      }]}
    ]);
    expect(JSON.stringify(options)).not.toContain('private');
  });

  it('isolates each log from incoming trace headers and every other report', async () => {
    const incoming = 'c'.repeat(32);
    for (const path of ['/api/health', '/api/live']) {
      await onRequestError(new Error(), {method: 'GET', path, headers: {
        'sentry-trace': incoming + '-1234567890123456-1', traceparent: '00-' + incoming + '-1234567890123456-01'
      }}, {routeType: 'route', routePath: path, routerKind: 'App Router', revalidateReason: undefined});
    }
    await Promise.all(jobs);
    expect(send).toHaveBeenCalledTimes(2);
    const ids = [records(0), records(1)].map(([header, , event, , batch]) => {
      expect(batch.items).toHaveLength(1);
      expect(batch.items[0].trace_id).toBe(header.event_id);
      expect(event.contexts).toBeUndefined();
      return header.event_id;
    });
    expect(new Set(ids).size).toBe(2);
    expect(JSON.stringify(send.mock.calls)).not.toContain(incoming);
  });

  it('omits invalid coordinates and refuses work without shared capacity', async () => {
    readChunk.mockResolvedValueOnce(Buffer.from('short'));
    reportFailure('action', route, Object.assign(new Error(), {stack: 'Error\n    at .next/server/chunks/src_123._.js:1:200'}));
    await Promise.all(jobs);
    expect(records()[2].exception.values[0]).toEqual({type: 'ACTION_FAILED'});
    admission.mockResolvedValueOnce({code: 'RATE_LIMITED'}).mockResolvedValueOnce({code: 'UNAVAILABLE'});
    reportFailure('render', route);
    reportFailure('route', '/api/checkout');
    await Promise.all(jobs);
    expect(admission).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenCalledOnce();
  });

  it('leaves auth responses intact and respects transport backoff', async () => {
    send.mockResolvedValueOnce(new Response(null, {status: 429, headers: {'Retry-After': '120'}}));
    for (const status of [302, 400, 401, 429, 503]) {
      const response = new Response(null, {status});
      auth.mockResolvedValueOnce(response);
      expect(await POST(new Request(origin + '/api/auth/private'))).toBe(response);
    }
    expect(jobs).toHaveLength(1);
    await Promise.all(jobs);
    expect(records()[2].tags).toEqual({code: 'AUTH_REGRESSION', route: '/api/auth/[...all]'});
    vi.setSystemTime(clock + 90_000);
    reportFailure('render', route);
    await Promise.all(jobs);
    expect(send).toHaveBeenCalledOnce();
    vi.setSystemTime(clock + 121_000);
    reportFailure('render', route);
    await Promise.all(jobs);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('keeps the longest provider pause when a concurrent report fails later', async () => {
    const quota = Promise.withResolvers<Response>();
    const slower = Promise.withResolvers<Response>();
    send.mockReturnValueOnce(quota.promise).mockReturnValueOnce(slower.promise);
    reportFailure('render', route);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    reportFailure('route', '/api/checkout');
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    quota.resolve(new Response(null, {headers: {'X-Sentry-Rate-Limits': '180:error:organization'}}));
    await jobs[0];
    slower.reject(new Error('Synthetic network failure'));
    await jobs[1];

    vi.setSystemTime(clock + 179_000);
    reportFailure('action', '/[locale]/cabinet');
    await Promise.all(jobs);
    expect(send).toHaveBeenCalledTimes(2);
    expect(admission).toHaveBeenCalledTimes(2);
    vi.setSystemTime(clock + 180_000);
    reportFailure('action', '/[locale]/cabinet');
    await Promise.all(jobs);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('finishes checkout without waiting for delivery and never retries the store operation', async () => {
    const request = () => new Request(origin + '/api/checkout', {method: 'POST', body: '{}',
      headers: {origin, 'content-type': 'application/json', 'idempotency-key': 'private'}});
    const abort = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(abort.signal);
    send.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) =>
      init?.signal?.addEventListener('abort', () => reject(new Error('private timeout')))));
    const conflict = new Response(null, {status: 409});
    expect(await checkoutPost('/api/checkout', request(), async () => conflict)).toBe(conflict);
    expect(jobs).toHaveLength(0);
    const place = vi.fn(async () => {throw new Error('private database failure');});
    const response = await checkoutPost('/api/checkout', request(), place);
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe('UNAVAILABLE');
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(timeout).toHaveBeenCalledWith(1500);
    abort.abort();
    await Promise.all(jobs);
    expect(records()[2].tags).toEqual({route: '/api/checkout', code: 'CHECKOUT_REGRESSION'});
    expect(place).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  });
});
