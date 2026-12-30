import {parseServerEnv} from './schema.ts';
import {defaultHost, productionOrigin, reviewBranch, siteName, storefrontTarget, type Deployment} from './origins.ts';

type Environment = Record<string, string | undefined>;
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);

function invalid(key: string): never {
  throw new Error(`Invalid deployment configuration. Check ${key}. Values are hidden.`);
}

function localOrigin(value: string | undefined) {
  if (value === undefined) return true;
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return loopback.has(url.hostname) && ['http:', 'https:'].includes(url.protocol) && url.origin === value;
}

function checkLocalDatabase(value: string | undefined) {
  if (value === undefined) return;
  if (!URL.canParse(value)) invalid('DATABASE_URL');
  const url = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !loopback.has(url.hostname) ||
      [...url.searchParams].some(([key, val]) => key !== 'schema' || val !== 'public')) invalid('DATABASE_URL');
}

function checkDatabase(value: string, stage: Deployment['stage']) {
  const url = new URL(value);
  const query = url.searchParams;
  // pg accepts connection overrides in the query string. Only reviewed options may cross this boundary.
  // Keep the operator role and the other deployment's database out of Netlify.
  const directOhio = /^ep-[a-z0-9-]+(?:\.c-[0-9]+)?\.us-east-2\.aws\.neon\.tech$/;
  if (url.username !== 'store_runtime' || !url.password || url.pathname !== '/store_' + stage || url.hash ||
      !directOhio.test(url.hostname) || url.hostname.split('.')[0].endsWith('-pooler') || (url.port && url.port !== '5432') ||
      query.get('sslmode') !== 'verify-full' ||
      [...query].some(([key, val]) => query.getAll(key).length !== 1 ||
        !(key === 'sslmode' || (key === 'schema' && val === 'public') || (key === 'channel_binding' && val === 'require')))) {
    invalid('DATABASE_URL');
  }
}

// Netlify supplies the main URL even on branch deploys. Only the approved branch can issue a preview.
export function readDeployment(input: Environment, phase: 'build' | 'runtime', builtOrigin = input.NEXT_PUBLIC_APP_URL): Deployment | null {
  const hosted = [input.NETLIFY, input.CONTEXT, input.SITE_NAME, input.DEPLOY_PRIME_URL, input.STORE_ENV]
    .some(value => value !== undefined);
  if (!hosted) {
    if (!localOrigin(input.BETTER_AUTH_URL)) invalid('BETTER_AUTH_URL');
    if (!localOrigin(input.NEXT_PUBLIC_APP_URL) || !localOrigin(builtOrigin)) invalid('NEXT_PUBLIC_APP_URL');
    checkLocalDatabase(input.DATABASE_URL);
    return null;
  }

  if (input.SITE_NAME !== siteName) invalid('SITE_NAME');
  const target = storefrontTarget(input.NEXT_PUBLIC_APP_URL);
  if (!target || builtOrigin !== target.origin) invalid('NEXT_PUBLIC_APP_URL');
  if (input.STORE_ENV !== target.stage) invalid('STORE_ENV');
  if (input.BETTER_AUTH_URL !== target.origin) invalid('BETTER_AUTH_URL');

  const preview = target.stage === 'preview';
  if (input.URL !== productionOrigin && !(preview && input.URL === 'https://' + defaultHost)) invalid('URL');
  // Functions receive SITE_NAME and URL, but the branch metadata is guaranteed only during the build.
  if (phase === 'build' && input.NETLIFY !== 'true') invalid('NETLIFY');
  if (phase === 'build' || input.CONTEXT !== undefined) {
    if (input.CONTEXT !== (preview ? 'branch-deploy' : 'production')) invalid('CONTEXT');
  }
  if ((phase === 'build' || input.BRANCH !== undefined) && input.BRANCH !== (preview ? reviewBranch : 'main')) invalid('BRANCH');
  // Production is bound to URL above. Only Preview needs a separate branch origin.
  if (preview && (phase === 'build' || input.DEPLOY_PRIME_URL !== undefined) && input.DEPLOY_PRIME_URL !== target.origin) {
    invalid('DEPLOY_PRIME_URL');
  }

  if (input.NODE_TLS_REJECT_UNAUTHORIZED === '0') invalid('NODE_TLS_REJECT_UNAUTHORIZED');
  if (input.TEST_DATABASE_URL || input.TEST_POSTGRES_PASSWORD || input.POSTGRES_PASSWORD) invalid('local database settings');
  if (input.EMAIL_PROVIDER !== 'resend') invalid('EMAIL_PROVIDER');
  if (input.RESEND_DEBUG === 'true' || input.RESEND_BASE_URL) invalid('Resend SDK overrides');
  const env = parseServerEnv(input);
  if (!env.GOOGLE_CLIENT_ID?.trim() || !env.GOOGLE_CLIENT_SECRET?.trim()) invalid('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET');
  if (input.DIRECT_URL || input.MIGRATION_DATABASE_URL || input.SHADOW_DATABASE_URL ||
      input.PGHOST || input.PGPORT || input.PGOPTIONS || input.PGSSLMODE) invalid('database overrides');
  checkDatabase(env.DATABASE_URL, target.stage);
  return target;
}
