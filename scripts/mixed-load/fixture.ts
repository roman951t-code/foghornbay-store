import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile, readdir} from 'node:fs/promises';
import {PrismaPg} from '@prisma/adapter-pg';
import {Client} from 'pg';
import {PrismaClient} from '../../src/generated/prisma/client';
import {prismaPoolConfig} from '../../src/server/db/pool-config';
import {seedCatalog} from '../../prisma/seed/catalog';
import {seedDemoCatalog} from '../../prisma/seed/demo';
import {loadDemoCatalog} from '../../prisma/seed/fixtures';
import {loadHostedCatalog, seedHostedCatalog} from '../../prisma/seed/hosted';
import {buildPerformanceCatalog} from '../../prisma/seed/performance';
import {migrationManifest, source} from '../lib/catalog-migrations';
import {assertLocalDatabase} from '../lib/database-target.mjs';

export async function assertLocalBuild() {
  assert.ok(!process.env.NETLIFY && !process.env.STORE_ENV && !process.env.DATABASE_URL && !process.env.RESEND_API_KEY &&
    !process.env.GOOGLE_CLIENT_ID && !process.env.SENTRY_DSN && process.env.NODE_ENV === 'production');
  assert.ok(!(await readdir('.')).some(p => /^\.env(?:\.|$)/.test(p) && p !== '.env.example'));
}

export async function disposableCatalog(size: number, run: (sql: Client, url: string, slug: string) => Promise<void>) {
  const test = assertLocalDatabase(process.env.TEST_DATABASE_URL, 'test');
  const admin = new Client({connectionString: test});
  const name = 'store_e2e_' + randomUUID().replaceAll('-', '');
  const target = new URL(test);
  target.pathname = '/' + name;
  const sql = new Client({connectionString: target.href});
  const identity = 'SELECT current_database() AS name, current_user AS role';
  let created = false;
  await admin.connect();
  try {
    assert.deepEqual((await admin.query(identity)).rows[0], {name: 'store_fullstack_test', role: 'store_test'});
    assert.ok((await admin.query('SELECT pg_try_advisory_lock(46046, 3146) AS acquired')).rows[0].acquired,
      'Another local browser or load run is active');
    await admin.query('CREATE DATABASE ' + name);
    created = true;
    await sql.connect();
    assert.deepEqual((await sql.query(identity)).rows[0], {name, role: 'store_test'});
    for (const entry of await migrationManifest()) {
      await sql.query(await readFile(source + '/' + entry.name + '/migration.sql', 'utf8'));
    }
    await sql.query('INSERT INTO "ExchangeRate" ("usdToUah") VALUES (40)');
    const db = new PrismaClient({adapter: new PrismaPg(prismaPoolConfig(target.href))});
    try {
      if (size === 42) await seedDemoCatalog(db);
      else if (size === 84) await seedHostedCatalog(db, 'fixture', (await loadHostedCatalog()).digest);
      else {
        assert.equal(size, 1000);
        await seedCatalog(db, buildPerformanceCatalog(await loadDemoCatalog()), 'performance-fixture');
      }
      assert.equal(await db.product.count(), size);
    } finally {
      await db.$disconnect();
    }
    const slug = size === 1000 ? 'perf-arco-studio-p01' : 'arco-studio';
    // Include multiple review pages on a popular product and a long tail of less reviewed ones.
    await sql.query(`
      INSERT INTO "User" (id, name, email, "updatedAt")
      SELECT 'reader-' || i, 'Reader', 'reader-' || i || '@example.test', now() FROM generate_series(1, 24) i;
      INSERT INTO "Customer" ("userId") SELECT 'reader-' || i FROM generate_series(1, 24) i;
    `);
    await sql.query(`
      INSERT INTO "Review" ("productId", "customerId", locale, "ratingHalfSteps", comment, status)
      SELECT p.id, c.id, 'en', 5 + i % 6, 'Fixture review ' || i || '. The finish holds up well after daily use.',
             CASE WHEN i = 24 THEN 'PENDING' ELSE 'PUBLISHED' END::"ReviewStatus"
      FROM (SELECT id, slug, row_number() OVER (ORDER BY slug) AS n FROM "Product") p
      CROSS JOIN generate_series(1, 24) i JOIN "Customer" c ON c."userId" = 'reader-' || i
      WHERE p.slug = $1 OR i <= p.n % 6`, [slug]);
    await sql.query('ANALYZE');
    await run(sql, target.href, slug);
  } finally {
    try {
      await sql.end();
      if (created) await admin.query('DROP DATABASE ' + name + ' WITH (FORCE)');
    } finally {await admin.end();}
  }
}
