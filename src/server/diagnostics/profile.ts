import 'server-only';
import type {Deployment} from '@/env/origins';

export function diagnosticsProfile(target: Deployment | null, release: string | undefined,
  env: Record<string, string | undefined>) {
  if (!target || env.NODE_ENV !== 'production' || env.CI ||
      env.STORE_SENTRY_ENVIRONMENT !== target.stage || !release || !/^[0-9a-f]{40}$/.test(release) ||
      (env.COMMIT_REF !== undefined && env.COMMIT_REF !== release)) return null;

  // Pin the separately reviewed ingest host and project. Never parse or log arbitrary DSNs in the SDK.
  const match = /^https:\/\/([a-f0-9]{32})@(o\d+\.ingest\.(?:(?:us|de)\.)?sentry\.io)\/([1-9]\d{0,19})$/
    .exec(env.STORE_SENTRY_DSN ?? '');
  if (!match || env.STORE_SENTRY_PROJECT !== match[2] + '/' + match[3]) return null;
  return {
    environment: target.stage, release,
    endpoint: 'https://' + match[2] + '/api/' + match[3] + '/envelope/',
    key: match[1]
  };
}

export type DiagnosticsProfile = NonNullable<ReturnType<typeof diagnosticsProfile>>;
