import 'server-only';
import {randomUUID} from 'node:crypto';
import {addItemToEnvelope, createEventEnvelope, SDK_VERSION, serializeEnvelope, type Envelope} from '@sentry/core';
import {getServerEnv} from '@/env/server';
import {getDatabase} from '@/server/db';
import {reserve, type Budget} from '@/server/limits/windows';
import {coordinate} from './coordinate';
import type {Failure} from './failure';
import type {DiagnosticsProfile} from './profile';

export function budgets(environment: DiagnosticsProfile['environment'], {code, route}: Failure): Budget[] {
  return [
    ['diagnostics-minute', [environment, code, route].join(':'), 1, 60],
    ['diagnostics-day', environment, environment === 'preview' ? 10 : 50, 86400]
  ];
}

async function serialize({environment, release}: DiagnosticsProfile, {route, code}: Failure, error: unknown) {
  const frame = await coordinate(error);
  const timestamp = Date.now() / 1000;
  const eventId = randomUUID().replaceAll('-', '');
  const sdk = {name: 'sentry.javascript.core', version: SDK_VERSION, settings: {infer_ip: 'never'}} as const;
  // Construct both records from scratch. No SDK initialization, automatic scope or console capture.
  const event = createEventEnvelope({
    event_id: eventId, timestamp, platform: 'node', level: 'error', sdk,
    environment, release, tags: {route, code}, fingerprint: [environment, route, code],
    exception: {values: [{type: code, ...(frame && {stacktrace: {frames: [frame]}})}]}
  });
  // The log protocol requires a trace_id. Reuse only this event's random ID, never request context.
  const text = (value: string) => ({type: 'string', value} as const);
  const envelope = addItemToEnvelope<Envelope>(event, [
    {type: 'log', item_count: 1, content_type: 'application/vnd.sentry.items.log+json'},
    {
      version: 2, ingest_settings: {infer_ip: 'never', infer_user_agent: 'never'},
      items: [{
        timestamp, trace_id: eventId, level: 'error', severity_number: 17, body: code,
        attributes: {
          'sentry.environment': text(environment), 'sentry.release': text(release),
          'sentry.sdk.name': text(sdk.name), 'sentry.sdk.version': text(sdk.version),
          'sentry.is_localhost': {type: 'boolean', value: false}, route: text(route), code: text(code)
        }
      }]
    }
  ]);
  const body = serializeEnvelope(envelope);
  if (typeof body !== 'string') throw new Error('Unexpected diagnostic format');
  return body;
}

function backoff(headers: Headers) {
  const retry = headers.get('retry-after') ?? '';
  const delay = Number(retry) || (Date.parse(retry) - Date.now()) / 1000 || 0;
  const quotas = (headers.get('x-sentry-rate-limits') ?? '').split(',').map(rule => Number(rule.split(':')[0]) || 0);
  return Math.min(86400, Math.max(60, delay, ...quotas)) * 1000;
}

// Shared reservations cap attempts across workers. Also shed bursts before touching the pool.
const recent = new Map<string, number>();
let pausedUntil = 0;

function pause(delay = 60_000) {
  // Reports can finish out of order. A later failure must not shorten a provider's wait.
  pausedUntil = Math.max(pausedUntil, Date.now() + delay);
}

export async function deliver(profile: DiagnosticsProfile, failure: Failure, error: unknown) {
  const key = [profile.environment, failure.code, failure.route].join(':');
  const now = Date.now();
  if (pausedUntil > now || (recent.get(key) ?? 0) > now) return;
  recent.set(key, now + 60_000);
  try {
    const denied = await reserve(getDatabase(), getServerEnv().BETTER_AUTH_SECRET, budgets(profile.environment, failure));
    if (denied) {
      if (denied.code === 'UNAVAILABLE') pause();
      return;
    }
    const body = await serialize(profile, failure, error);
    const response = await fetch(profile.endpoint, {
      method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(1500),
      headers: {'Content-Type': 'application/x-sentry-envelope',
        'X-Sentry-Auth': 'Sentry sentry_version=7, sentry_key=' + profile.key},
      body
    });
    if (!response.ok || response.headers.has('x-sentry-rate-limits')) pause(backoff(response.headers));
    await response.body?.cancel();
  } catch {
    // Delivery is best effort. No recursive reports, retries, fallback console or store mutations.
    pause();
  }
}
