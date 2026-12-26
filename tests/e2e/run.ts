import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, readdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {release} from 'node:os';
import {createInterface} from 'node:readline';
import {Client} from 'pg';
import {PrismaPg} from '@prisma/adapter-pg';
import {chromium} from 'playwright-core';
import {PrismaClient} from '../../src/generated/prisma/client';
import {prismaPoolConfig} from '../../src/server/db/pool-config';
import {seedCatalog} from '../../prisma/seed/catalog';
import {loadDemoCatalog} from '../../prisma/seed/fixtures';
import {loadProjectEnv} from '../../scripts/lib/load-env.mjs';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {browserProfile, runFreshness, runJourneys} from './journeys';
import {rehearseRelease} from './release';

const origin = 'http://localhost:3146';
const next = 'node_modules/next/dist/bin/next';

async function serveStore(env: NodeJS.ProcessEnv, run: () => Promise<void>, development = false) {
  const command = development ? ['dev', '--turbopack'] : ['start'];
  const server = spawn(process.execPath, [next, ...command, '--hostname', 'localhost', '--port', '3146'],
    {env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true});
  const stopped = once(server, 'exit');
  const output = createInterface({input: server.stdout});
  const ready = new Promise<void>((resolve, reject) => {
    output.on('line', line => {if (line.includes('Ready in')) resolve();});
    output.once('close', () => reject(new Error('E2E storefront stopped before it was ready.')));
    server.once('error', reject);
  });
  const timeout = AbortSignal.timeout(60_000);
  try {
    await Promise.race([ready, once(timeout, 'abort').then(() => {throw new Error('E2E startup timed out.');})]);
    await run();
  } finally {
    output.close();
    if (server.exitCode === null && server.signalCode === null) server.kill();
    await stopped;
  }
}

async function main() {
  const intent = process.argv.includes('--intent');
  const releaseSmoke = process.argv.includes('--release');
  const hostedCatalog = process.argv.includes('--hosted-catalog');
  const payload = process.argv.includes('--payload');
  const delivery = payload || process.argv.includes('--delivery');
  const semantics = process.argv.includes('--semantics');
  const transitions = process.argv.includes('--transitions');
  const freshness = process.argv.includes('--freshness');
  const isolated = intent || transitions || releaseSmoke || hostedCatalog || delivery || semantics || freshness;
  if (isolated) assert.equal(process.argv.length, 3, 'Run the selected journey separately');
  // Next reads dotenv independently. Refuse an existing operator checkout before opening any database.
  if (isolated) {
    assert.ok(!(await readdir('.')).some(name => /^\.env(?:\.|$)/.test(name) && name !== '.env.example'),
      'Use an isolated release checkout without local env files');
    assert.ok(!process.env.NETLIFY && !process.env.STORE_ENV);
  }
  loadProjectEnv();
  const test = assertLocalDatabase(process.env.TEST_DATABASE_URL, 'test');
  const admin = new Client({connectionString: test});
  const nonce = randomUUID().replaceAll('-', '');
  const database = 'store_e2e_' + nonce;
  const target = new URL(test);
  target.pathname = '/' + database;
  const sql = new Client({connectionString: target.href});
  let created = false;
  await admin.connect();
  try {
    const {rows: [identity]} = await admin.query('SELECT current_database() AS name, current_user AS role');
    assert.deepEqual(identity, {name: 'store_fullstack_test', role: 'store_test'});
    // Each run owns the build directory and the fixed storefront port until cleanup.
    const lock = await admin.query('SELECT pg_try_advisory_lock(46046, 3146) AS acquired');
    assert.ok(lock.rows[0].acquired, 'Another storefront E2E suite is already running.');
    await admin.query('CREATE DATABASE ' + database);
    created = true;
    // Only this disposable database resolves the test clock ahead of the built-in clock.
    await admin.query('ALTER DATABASE ' + database + ' SET search_path TO public, pg_catalog');
    await sql.connect();
    for (const dir of (await readdir('prisma/migrations', {withFileTypes: true})).filter(d => d.isDirectory()).sort((a,b) => a.name.localeCompare(b.name))) {
      await sql.query(await readFile(join('prisma/migrations', dir.name, 'migration.sql'), 'utf8'));
    }
    await sql.query(`
      CREATE TABLE e2e_clock (offset_by interval NOT NULL);
      INSERT INTO e2e_clock VALUES (interval '0 seconds');
      CREATE FUNCTION public.clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE AS
        'SELECT pg_catalog.clock_timestamp() + offset_by FROM public.e2e_clock';
      INSERT INTO "ExchangeRate" ("usdToUah") VALUES (40)
    `);
    const db = new PrismaClient({adapter: new PrismaPg(prismaPoolConfig(target.href))});
    try {
      if (intent || hostedCatalog || delivery || semantics) {
        const {loadHostedCatalog, seedHostedCatalog} = await import('../../prisma/seed/hosted');
        await seedHostedCatalog(db, 'fixture', (await loadHostedCatalog()).digest);
      } else {
        // Fixed regression controls use the original two sold-out models and inject their own SKU discounts.
        // The hosted-catalog and delivery journeys above exercise the portfolio inventory.
        await seedCatalog(db, await loadDemoCatalog(), 'demo');
      }
    } finally {await db.$disconnect();}
    // Keep the layout journey independent of the demo campaign end dates. Integration tests check the real windows.
    await sql.query('UPDATE "Promotion" SET "endsAt" = NULL');
    const env: NodeJS.ProcessEnv = {...process.env, NODE_ENV: 'production', DATABASE_URL: target.href, BETTER_AUTH_URL: origin,
      NEXT_PUBLIC_APP_URL: origin, BETTER_AUTH_SECRET: randomBytes(32).toString('hex'), EMAIL_PROVIDER: 'test',
      RESEND_API_KEY: '', EMAIL_FROM: '', EMAIL_ALLOWED_RECIPIENTS: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '',
      NEXT_TELEMETRY_DISABLED: '1'};
    const channel = process.env.E2E_BROWSER_CHANNEL || 'msedge';
    if (intent) {
      const {checkIntentSearch} = await import('./intent-search');
      await serveStore({...env, NODE_ENV: 'development', STORE_AI_SEARCH: 'fixture'}, async () => {
        const browser = await chromium.launch({channel});
        try {await checkIntentSearch(browser, origin);} finally {await browser.close();}
      }, true);
      return;
    }
    if (releaseSmoke) {
      const browser = await chromium.launch({channel});
      try {await rehearseRelease(browser, env, sql, run => serveStore(env, run));} finally {await browser.close();}
      return;
    }
    const build = spawnSync(process.execPath, [next, 'build'], {env, stdio: 'inherit', windowsHide: true});
    if (build.status !== 0) throw new Error('E2E production build failed.');
    await serveStore(env, async () => {
      const browser = await chromium.launch({channel});
      try {
        if (freshness) {
          await runFreshness(browser, origin, sql, nonce);
          return;
        }
        const artifacts = join('.local', 'e2e', nonce);
        await mkdir(artifacts, {recursive: true});
        if (semantics) {
          const {runSemantics} = await import('./semantics');
          await runSemantics(browser, origin, artifacts);
          return;
        }
        if (delivery) {
          const {runDelivery} = await import('./delivery');
          await runDelivery(browser, origin, nonce, artifacts, sql, payload);
          if (payload) {
            const {checkClientMessages} = await import('./client-messages');
            await checkClientMessages(browser, origin, nonce);
          }
          return;
        }
        if (hostedCatalog) {
          const {runHostedCatalog} = await import('./hosted-catalog');
          await runHostedCatalog(browser, origin, nonce, artifacts, sql);
          return;
        }
        if (process.argv.includes('--accessibility')) {
          const {runAccessible} = await import('./accessible-journey');
          await runAccessible(browser, origin, nonce, artifacts);
          return;
        }
        await runJourneys(browser, origin, sql, nonce, artifacts, transitions);
        await writeFile(join(artifacts, 'run.json'), JSON.stringify({browser: browser.version(), platform: process.platform,
          os: release(), node: process.version, channel, font: 'Open Sans', ...browserProfile,
          journeys: transitions ? ['auth-dialogs', 'catalog-to-order', 'expired-quote-retry', 'checkout-recovery'] :
            ['cabinet-pages', 'product-detail', 'product-filters', 'product-carousels', 'catalog-navigation', 'auth-dialogs', 'catalog-to-order', 'wishlist-transfer', 'expired-quote-retry', 'checkout-recovery', 'response-freshness', 'presentation-indexing']}, null, 2) + '\n');
        console.log(transitions ? 'PASSED four transition journeys.' : 'Passed twelve E2E journeys. Snapshots and run profile in ' + artifacts);
      } finally {await browser.close();}
    });
  } finally {
    try {await sql.end();} finally {
      try {if (created) await admin.query('DROP DATABASE ' + database + ' WITH (FORCE)');} finally {await admin.end();}
    }
  }
}

await main();
