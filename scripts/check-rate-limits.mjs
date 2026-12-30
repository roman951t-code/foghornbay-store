import assert from 'node:assert/strict';
import {existsSync, globSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {URLPattern} from 'node:url';
import {config as catalog} from '../netlify/edge-functions/limit-catalog.ts';
import {config as auth} from '../netlify/edge-functions/limit-sign-in.ts';

// Netlify can publish a deploy even when post-processing rejects its rules.
export function checkRateLimits(root) {
  const approved = new Set(['limit-catalog.ts', 'limit-sign-in.ts'].map(name => join('netlify', 'edge-functions', name)));
  for (const file of globSync('netlify/{edge-functions,functions}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}', {cwd: root})) {
    if (approved.has(file)) continue;
    assert.doesNotMatch(readFileSync(join(root, file), 'utf8'), /\brateLimit\b/,
      `Netlify Free allows two rules. Additional function rule in ${file}`);
  }
  const toml = join(root, 'netlify.toml');
  if (existsSync(toml)) {
    assert.doesNotMatch(readFileSync(toml, 'utf8').replace(/#.*$/gm, ''), /\brate_limit\b/,
      'Netlify Free allows two rules. Additional redirect rule in netlify.toml');
  }

  for (const [name, config, windowLimit] of [['catalog', catalog, 150], ['auth', auth, 60]]) {
    assert.equal(typeof config.path, 'string', `Use one URLPattern for ${name}`);
    assert.deepEqual(config.rateLimit, {windowLimit, windowSize: 60, aggregateBy: ['ip', 'domain']},
      `Unexpected ${name} rate limit`);
  }
  const browse = new URLPattern({pathname: catalog.path});
  const login = new URLPattern({pathname: auth.path});
  for (const pathname of ['/', '/uk', '/catalog', '/uk/c/audio', '/p/product',
    '/api/catalog/search', '/api/catalog/tree', '/api/catalog/compare']) {
    assert.ok(browse.test({pathname}) && !login.test({pathname}), 'Unexpected browsing scope: ' + pathname);
  }
  for (const pathname of ['/checkout','/api/checkout','/api/auth/callback/google','/_next/image']) {
    assert.ok(!browse.test({pathname}) && !login.test({pathname}), 'Unexpected limit: ' + pathname);
  }
  assert.ok(login.test({pathname:'/api/auth/sign-in/email'}), 'Missing sign-in protection');
}

if (import.meta.main) {
  checkRateLimits(process.cwd());
  console.log('Netlify Free rate limits checked (2/2).');
}
