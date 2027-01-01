import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cp, mkdir, mkdtemp, rename, rm} from 'node:fs/promises';
import {join} from 'node:path';
import type {Client} from 'pg';
import type {Browser} from 'playwright-core';
import {articles, checkBytes, inspectArtifact, privateValues} from '../../scripts/verification/artifact.mjs';
import {contactEmail} from '../../src/lib/store-contact';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';

type ArticleMode = 'on-demand' | 'seeded';

function buildRelease(runtime: NodeJS.ProcessEnv, mode: ArticleMode) {
  assert.ok(!runtime.NETLIFY && !runtime.STORE_ENV && runtime.EMAIL_PROVIDER === 'test');
  const {PATH, HOME, TMPDIR, NEXT_PUBLIC_APP_URL, BETTER_AUTH_URL, BETTER_AUTH_SECRET} = runtime;
  const env: NodeJS.ProcessEnv = {PATH, HOME, TMPDIR, NEXT_PUBLIC_APP_URL, BETTER_AUTH_URL, BETTER_AUTH_SECRET,
    CI: 'true', NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'production', EMAIL_PROVIDER: 'test'};
  if (mode === 'seeded') env.DATABASE_URL = runtime.DATABASE_URL;
  const build = spawnSync(process.execPath, ['node_modules/next/dist/bin/next', 'build'], {env, maxBuffer: 16 * 1024 * 1024});
  assert.equal(build.status, 0, 'Isolated release build failed');
  for (const output of [build.stdout, build.stderr]) checkBytes(output, privateValues(runtime));
  const artifact = inspectArtifact({env: runtime, seeded: mode === 'seeded'});
  console.log('Reviewed before startup', mode, JSON.stringify(artifact));
  return artifact;
}

// Only the disposable runner can stop this listener and block its readiness probe.
export async function rehearseRelease(browser: Browser, env: NodeJS.ProcessEnv, sql: Client,
  serve: (run: () => Promise<void>) => Promise<void>) {
  const origin = env.NEXT_PUBLIC_APP_URL;
  assert.equal(origin, 'http://localhost:3146');
  const database = (await sql.query('SELECT current_database() AS name')).rows[0].name;
  assert.match(database, /^store_e2e_[a-f0-9]{32}$/);
  assert.ok(env.DATABASE_URL);
  assert.equal(new URL(env.DATABASE_URL).pathname, '/' + database);
  await mkdir('.local', {recursive: true});
  const dir = await mkdtemp(join('.local', 'release-'));
  const saved = join(dir, 'previous');
  try {
    const previous = buildRelease(env, 'on-demand');
    // Save cold output before any first request writes generated articles to disk.
    const skip = new Set([join('.next', 'cache'), join('.next', 'dev')]);
    await cp('.next', saved, {recursive: true, filter: path => !skip.has(path)});
    await serve(() => smokeRelease(browser, env, 'on-demand'));
    const candidate = buildRelease(env, 'seeded');
    assert.notEqual(candidate.buildId, previous.buildId);
    for (const key of ['lock', 'config', 'migrations'] as const) assert.equal(candidate[key], previous[key]);

    await serve(async () => {
      await smokeRelease(browser, env, 'seeded');
      // Commit a marker in the runner's own table, independent of the temporary fault.
      assert.equal((await sql.query("UPDATE e2e_clock SET offset_by = interval '1 second'")).rowCount, 1);
      await sql.query('BEGIN');
      try {
        await sql.query("SET LOCAL lock_timeout = '2s'");
        await sql.query('LOCK TABLE "RequestWindow" IN ACCESS EXCLUSIVE MODE');
        const probe = (path: string) => fetch(origin + path, {redirect: 'error', signal: AbortSignal.timeout(7000)});
        assert.equal((await probe('/api/live')).status, 200);
        const failed = await probe('/api/health');
        assert.equal(failed.status, 503);
        assert.match(failed.headers.get('cache-control') ?? '', /no-store/);
      } finally {await sql.query('ROLLBACK');}
    });

    // With no safe fallback a first launch must stop here. This tests only loopback.
    await assert.rejects(fetch(origin + '/checkout', {redirect: 'error', signal: AbortSignal.timeout(3000)}),
      error => error instanceof TypeError && error.cause instanceof Error &&
        'code' in error.cause && error.cause.code === 'ECONNREFUSED');
    await rename('.next', join(dir, 'candidate'));
    await rename(saved, '.next');
    assert.deepEqual(inspectArtifact({env}), previous, 'Restored build differs from the reviewed output');
    await serve(() => smokeRelease(browser, env, 'on-demand'));
    const marker = await sql.query("SELECT offset_by = interval '1 second' AS retained FROM e2e_clock");
    assert.deepEqual(marker.rows, [{retained: true}]);
    console.log('PASSED local pause, restored build and retained test write', previous.buildId);
  } finally {await rm(dir, {recursive: true, force: true});}
}

async function smokeRelease(browser: Browser, env: NodeJS.ProcessEnv, mode: ArticleMode) {
  const origin = env.NEXT_PUBLIC_APP_URL;
  assert.equal(origin, 'http://localhost:3146');
  const markers = privateValues(env);
  const page = await browser.newPage({baseURL: origin, serviceWorkers: 'block'});
  let errors = 0;
  page.on('pageerror', () => errors++);
  page.on('console', msg => { if (msg.type() === 'error') errors++; });
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const cache = new Set<string>();
  try {
    for (const prefix of ['/uk', '']) {
      for (const slug of articles) {
        const path = prefix + '/' + slug;
        const first = await page.request.get(path, {maxRedirects: 0});
        assert.equal(first.status(), 200, path);
        assert.match(first.headers()['cache-control'], /s-maxage=60\b/);
        // A document can synchronize the URL locale. No identity or session belongs on an article.
        for (const cookie of first.headersArray().filter(h => h.name.toLowerCase() === 'set-cookie')) {
          assert.ok(cookie.value.split(';')[0] === 'NEXT_LOCALE=' + (prefix ? 'uk' : 'en'), 'Unexpected article cookie');
        }
        const state = first.headers()['x-nextjs-cache'];
        assert.equal(state, mode === 'seeded' ? 'HIT' : 'MISS', 'Unexpected first article cache state');
        cache.add(state);
        const html = await first.text();
        checkBytes(html, markers, true);
        assert.ok(html.includes('rel="canonical" href="' + origin + path + '"'), 'Unexpected canonical');
        if (slug === 'cookie-policy') {
          const article = html.slice(html.indexOf('<article'), html.indexOf('</article>'));
          assert.ok(article.includes((prefix ? uk : en).Information.motionStorage), 'Stale animation preferences notice');
        }
        if (slug === 'privacy-policy') {
          const article = html.slice(html.indexOf('<article'), html.indexOf('</article>'));
          assert.ok(article.includes((prefix ? uk : en).Information.contactGuidance), 'Stale privacy notice');
          assert.ok(article.includes((prefix ? uk : en).Information.retentionGuidance), 'Stale retention notice');
          assert.ok(article.includes('href="mailto:' + contactEmail + '"'), 'Missing privacy mailbox');
        }
        // With no router state the Next.js cache key is the empty _rsc parameter.
        const flight = await page.request.get(path + '?_rsc=', {headers: {RSC: '1', 'Sec-Fetch-Dest': 'empty'}, maxRedirects: 0});
        assert.equal(flight.status(), 200);
        assert.match(flight.headers()['content-type'], /text\/x-component/);
        assert.ok(!flight.headers()['set-cookie']);
        checkBytes(await flight.body(), markers, true);
      }
      await page.goto(prefix + '/faq');
      await page.locator('article h1').waitFor();
      assert.equal(await page.locator('html').getAttribute('lang'), prefix ? 'uk' : 'en');
      await page.locator('header .header-cart').click();
      await page.getByRole('dialog').waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({state: 'hidden'});
      const asset = await page.locator('script[src^="/_next/static/"]').first().getAttribute('src');
      assert.ok(asset);
      const response = await page.request.get(asset);
      assert.equal(response.status(), 200);
      checkBytes(await response.body(), markers, true);
      assert.equal((await page.request.get(asset + '.map')).status(), 404);
    }
    for (const path of ['/api/live', '/api/health', '/api/auth/get-session']) {
      const response = await page.request.get(path);
      assert.equal(response.status(), 200);
      assert.match(response.headers()['cache-control'], /no-store/);
      if (path.endsWith('session')) assert.ok(await response.json() === null);
    }
    assert.equal(errors, 0, 'Unexpected browser errors during hydration');
    console.log('PASSED', mode, articles.length * 2, 'first HTML and RSC pairs, hydration, assets, probes and guest session', [...cache]);
  } finally {await page.close();}
}
