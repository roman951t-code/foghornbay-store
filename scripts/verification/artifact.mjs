import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {digest, readJson} from './inputs.mjs';

// Independent release inventory. Changes to routes or prerender eligibility need review.
export const articles = ['about-us', 'faq', 'guarantee', 'shipping-terms', 'return-refund',
  'public-offer', 'terms', 'privacy-policy', 'cookie-policy'];
const routes = [
  ...['', '/[...rest]', '/[slug]', '/c/[...segments]', '/cabinet', '/cabinet/feedback',
    '/cabinet/orders/[[...order]]', '/cabinet/reviewed', '/cabinet/sessions', '/cart', '/catalog',
    '/checkout', '/checkout/success/[orderId]', '/demo', '/p/[slug]', '/wishlist'].map(path => '/[locale]' + path),
  '/_global-error', '/_not-found', '/api/account/home', '/api/auth/[...all]', '/api/catalog/search',
  '/api/catalog/compare', '/api/catalog/tree', '/api/checkout', '/api/checkout/quote', '/api/health', '/api/live',
  // Database photos are served dynamically and never prerendered.
  '/local-catalog/[name]', '/robots.txt', '/sitemap.xml'
];

function checkInventory(actual, prerendered, seeded) {
  const expected = ['/_global-error', '/_not-found', '/robots.txt'];
  if (seeded) for (const locale of ['uk', 'en']) for (const slug of articles) expected.push('/' + locale + '/' + slug);
  const sorted = items => [...items].sort().join('\n');
  if (sorted(actual) !== sorted(routes) || sorted(prerendered) !== sorted(expected)) {
    throw Error('Unexpected application or prerendered routes');
  }
}

export function privateValues(env) {
  const keys = ['DATABASE_URL', 'BETTER_AUTH_SECRET', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET',
    'RESEND_API_KEY', 'EMAIL_FROM', 'STORE_SENTRY_DSN', 'SENTRY_AUTH_TOKEN'];
  const values = keys.map(k => env[k]);
  if (env.DATABASE_URL) values.push(decodeURIComponent(new URL(env.DATABASE_URL).password));
  return [...new Set(values.filter(Boolean).flatMap(value => [value, encodeURIComponent(value)]))];
}

// Never return matching text, paths, snippets or secret-derived identifiers.
export function checkBytes(bytes, markers, publicFile = false) {
  if (markers.some(value => bytes.includes(value))) throw Error('Private value in output');
  if (publicFile && /(?:sourceMappingURL\s*=|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|(?:postgres|postgresql):\/\/|\.local\/auth-inbox|BETTER_AUTH_SECRET|GOOGLE_CLIENT_SECRET|RESEND_API_KEY|STORE_SENTRY_DSN)/.test(bytes.toString('latin1'))) {
    throw Error('Private marker or source map in browser output');
  }
}

function files(root) {
  return readdirSync(root, {withFileTypes: true}).flatMap(entry => {
    if (entry.isSymbolicLink()) throw Error('Unexpected symlink in release files');
    const path = root + '/' + entry.name;
    return entry.isDirectory() ? files(path) : [path];
  });
}

function fingerprint(paths) {
  return digest(paths.sort().map(path => path + '\0' + digest(readFileSync(path))).join('\n'));
}

// The Netlify adapter copies public/ into the CDN root after Next.js finishes.
// Leave cache policy to the adapter and the application's response handlers.
const previewHeaders = '/*\n  X-Robots-Tag: noindex, nofollow\n';

export function prepareStaticHeaders(stage, directory = 'public') {
  const file = join(directory, '_headers');
  if (existsSync(file)) throw Error('Unexpected static header file');
  if (stage === 'preview') writeFileSync(file, previewHeaders, {flag: 'wx'});
}

export function inspectArtifact({env, seeded = false}) {
  const preview = env.STORE_ENV === 'preview';
  if (preview ? readFileSync('public/_headers', 'utf8') !== previewHeaders : existsSync('public/_headers')) {
    throw Error('Unexpected static indexing policy');
  }
  const origin = env.NEXT_PUBLIC_APP_URL;
  const id = readFileSync('.next/BUILD_ID', 'utf8').trim();
  // The diagnostics lookup must resolve the same revision as the delivered server.
  const builtCommit = readJson('.next/required-server-files.json').config.env.STORE_BUILD_COMMIT;
  if (env.STORE_ENV && (!/^[0-9a-f]{40}$/.test(env.COMMIT_REF ?? '') || builtCommit !== env.COMMIT_REF)) {
    throw Error('Server revision does not match the release');
  }
  const actual = Object.values(readJson('.next/app-path-routes-manifest.json'));
  const prerendered = Object.keys(readJson('.next/prerender-manifest.json').routes);
  checkInventory(actual, prerendered, seeded);
  const robots = readFileSync('.next/server/app/robots.txt.body', 'utf8').trim();
  const headers = readJson('.next/routes-manifest.json').headers;
  const excluded = headers.some(rule => rule.source === '/:path*' && rule.headers.some(
    h => h.key === 'X-Robots-Tag' && h.value === 'noindex, nofollow'));
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id) || excluded !== preview ||
      (preview ? robots !== 'User-Agent: *\nDisallow: /' : !robots.endsWith('Sitemap: ' + origin + '/sitemap.xml'))) {
    throw Error('Unexpected build identity or indexing policy');
  }
  const markers = privateValues(env);
  const assets = [...files('public'), ...files('.next/static')];
  const server = files('.next/server');
  const rendered = server.filter(path => path.startsWith('.next/server/app/') && /\.(?:html|rsc|body|meta)$/.test(path));
  const maps = server.filter(path => path.endsWith('.map'));
  if (!assets.some(path => path.endsWith('.js')) || !rendered.some(path => path.endsWith('.rsc')) || !maps.length) {
    throw Error('Incomplete release output');
  }
  for (const path of [...assets, ...rendered]) {
    if (/\.(?:map|pem|key|log)$|\/\.env(?:\.|$)/i.test(path)) throw Error('Unpublishable file in browser output');
    checkBytes(readFileSync(path), markers, true);
  }
  for (const path of server) checkBytes(readFileSync(path), markers);
  const manifests = ['.next/BUILD_ID', '.next/routes-manifest.json', '.next/prerender-manifest.json',
    '.next/app-path-routes-manifest.json', '.next/required-server-files.json'];
  for (const path of manifests) checkBytes(readFileSync(path), markers);
  return {
    buildId: id, routes: actual.length, prerendered: prerendered.length, assets: assets.length,
    responses: rendered.length, privateMaps: maps.length,
    lock: digest(readFileSync('package-lock.json')),
    config: fingerprint(['.nvmrc', '.npmrc', 'package.json', 'next.config.ts', ...files('netlify/edge-functions'),
      'scripts/verification/inputs.mjs', 'scripts/verification/artifact.mjs',
      'src/env/origins.ts', 'src/env/deployment.ts', 'src/env/schema.ts']),
    migrations: fingerprint(files('prisma/migrations')),
    browser: fingerprint(assets), output: fingerprint([...assets, ...server, ...manifests])
  };
}
