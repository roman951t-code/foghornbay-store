import 'server-only';
import type {ServerEnv} from '@/env/schema';
import type {AuthMessage} from './delivery';

const loopback = ['localhost', '127.0.0.1', '[::1]'];

export function localAuthOrigin(env: ServerEnv) {
  return loopback.includes(new URL(env.BETTER_AUTH_URL).hostname);
}

export function canPrefillLocalCode(env: ServerEnv, headers: Headers, channel: AuthMessage['channel']) {
  if (process.env.NODE_ENV !== 'development' || (channel === 'email' && env.EMAIL_PROVIDER !== 'test')) return false;
  const origin = new URL(env.BETTER_AUTH_URL);
  return loopback.includes(origin.hostname) && loopback.includes(new URL(env.DATABASE_URL).hostname) &&
    headers.get('origin') === origin.origin && headers.get('sec-fetch-site') === 'same-origin';
}
