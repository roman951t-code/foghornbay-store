import 'server-only';
import {randomUUID} from 'node:crypto';
import {createEventEnvelope, serializeEnvelope} from '@sentry/core';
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
  const timestamp = Date.now();
  // Construct both records from scratch. No SDK initialization, automatic scope or console capture.
  const event = serializeEnvelope(createEventEnvelope({
    event_id: randomUUID().replaceAll('-', ''), timestamp: timestamp / 1000, platform: 'node', level: 'error',
    environment, release, tags: {route, code}, fingerprint: [environment, route, code],
    exception: {values: [{type: code, ...(frame && {stacktrace: {frames: [frame]}})}]}
  }));
  if (typeof event !== 'string') throw new Error('Unexpected diagnostic format');
  // The Sentry otel_log item allows a standalone log without a trace or request identifier.
  const fields = {'sentry.environment': environment, 'sentry.release': release, route, code};
  const log = {
    time_unix_nano: String(timestamp) + '000000', severity_text: 'error', body: {string_value: code},
    attributes: Object.entries(fields).map(([key, value]) => ({key, value: {string_value: value}}))
  };
  return event + '\n{"type":"otel_log"}\n' + JSON.stringify(log);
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
