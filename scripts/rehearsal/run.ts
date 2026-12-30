import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {Pool, type PoolClient} from 'pg';
import {setNewsletterPreference} from '../../src/server/account/newsletter';
import {createDatabaseClient} from '../../src/server/db/factory';
import {prismaPoolConfig, storefrontPoolLimits} from '../../src/server/db/pool-config';
import {readExchangeRate, setManualRate} from '../../src/server/pricing/exchange-rates';
import {provisionCatalog} from './catalog';
import {withCluster, runtimeConnections, type Cluster} from './cluster';
import {prepareOrders, verifyOrders, verifyRecovery, type ReceiptProof} from './commerce';
import {applyGrants, migrate, verifyLedger} from './migrations';
import {verifyRuntime} from './roles';
import {reserve} from '../../src/server/limits/windows';
import {legacyReceipt} from './upgrade';
import {reviewExpiredAuth} from './expiry';
import {migrationManifest} from '../lib/catalog-migrations';
import {checkBackup, describeBackup} from './backup';

function connections(cluster: Cluster, database: Parameters<Cluster['url']>[0]) {
  const ownerUrl = cluster.url(database, 'store_migrator');
  const runtimeUrl = cluster.url(database, 'store_runtime');
  const owner = new Pool(prismaPoolConfig(ownerUrl, storefrontPoolLimits));
  const runtime = new Pool(prismaPoolConfig(runtimeUrl, storefrontPoolLimits));
  const provisioner = createDatabaseClient(ownerUrl);
  const shop = createDatabaseClient(runtimeUrl);
  return {ownerUrl, owner, runtime, provisioner, shop, async close() {
    await Promise.all([shop.$disconnect(), provisioner.$disconnect(), owner.end(), runtime.end()]);
  }};
}
type Store = ReturnType<typeof connections>;

async function exhaustPool(pool: Pool) {
  const held: PoolClient[] = [];
  try {
    for (let i = 0; i < storefrontPoolLimits.max; i++) held.push(await pool.connect());
    const start = performance.now();
    await assert.rejects(pool.query('SELECT 1'), /timeout exceeded when trying to connect/i);
    const waitMs = Math.round(performance.now() - start);
    assert.ok(waitMs >= storefrontPoolLimits.connectionTimeoutMillis - 100 && waitMs < 8000);
    console.log('PASSED saturated pool, wait ms', waitMs);
  } finally {for (const client of held) client.release();}
  assert.equal((await pool.query('SELECT 1 AS available')).rows[0].available, 1);
}

// Exercise two simultaneous revisions before the storefront opens its own pools.
async function overlap(cluster: Cluster, owner: Pool) {
  const config = prismaPoolConfig(cluster.url('fresh', 'store_runtime'), storefrontPoolLimits);
  const perRevision = runtimeConnections / (2 * storefrontPoolLimits.max);
  assert.ok(Number.isInteger(perRevision));
  const pools = Array.from({length: 2 * perRevision}, () => new Pool(config));
  const overflow = new Pool(config);
  const clients: PoolClient[] = [];
  try {
    for (const pool of pools) {
      for (let i = 0; i < storefrontPoolLimits.max; i++) clients.push(await pool.connect());
    }
    await assert.rejects(overflow.query('SELECT 1'), {code: '53300'});
    assert.equal((await owner.query('SELECT 1 AS available')).rows[0].available, 1);
    console.log('PASSED overlapping revisions, runtime slots', clients.length, 'operator access retained');
  } finally {
    for (const client of clients) client.release();
    await Promise.all([...pools, overflow].map(pool => pool.end()));
  }
}

async function deadlines(store: Store) {
  const blocker = await store.owner.connect();
  try {
    await blocker.query('BEGIN');
    await blocker.query('LOCK TABLE "ProductVariant" IN ACCESS EXCLUSIVE MODE');
    await assert.rejects(store.runtime.query('SELECT stock FROM "ProductVariant" LIMIT 1'), {code: '55P03'});
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
  }
  await assert.rejects(store.runtime.query('SELECT pg_sleep(6)'), {code: '57014'});
  assert.equal((await store.runtime.query('SELECT 1 AS available')).rows[0].available, 1);
  console.log('PASSED lock and statement deadlines, connection reusable');
}

async function upgrade(cluster: Cluster) {
  const store = connections(cluster, 'upgrade');
  try {
    await migrate(store.owner, store.ownerUrl, 'previous');
    await provisionCatalog(store.provisioner, true, 'demo');
    const checkReceipt = await legacyReceipt(store.shop);
    await migrate(store.owner, store.ownerUrl, 'upgrade');
    await checkReceipt();
    // Model a bad grant change, hold traffic, and repair forward without undoing schema or data.
    await store.owner.query('REVOKE SELECT ON "ExchangeRate" FROM store_runtime');
    await assert.rejects(store.runtime.query('SELECT 1 FROM "ExchangeRate"'), {code: '42501'});
    await applyGrants(store.owner);
    await verifyRuntime(store.runtime);
    await checkReceipt();
    console.log('PASSED populated upgrade, compatible reads and forward grant repair');
  } finally {await store.close();}
}

// Keep only the synthetic changes needed after the snapshot. Never infer consent from a restored row.
async function postSnapshot(store: Store, proof: ReceiptProof) {
  const {shop, provisioner} = store;
  const userId = proof.survivor.userId;
  await setNewsletterPreference(shop, userId, false);
  const optOut = await shop.newsletterPreference.findUniqueOrThrow({where: {userId}});
  assert.equal(optOut.subscribed, false);
  const delivery = await provisioner.orderNotification.update({
    where: {orderId: proof.erased.orderId}, data: {deliveredAt: new Date()}, select: {orderId: true, deliveredAt: true}
  });
  assert.ok(delivery.deliveredAt);
  await shop.session.deleteMany({where: {userId}});
  await shop.user.delete({where: {id: proof.erasedId}});
  return {delivery, optOut, erasedId: proof.erasedId};
}

async function reconcile(store: Store, facts: Awaited<ReturnType<typeof postSnapshot>>) {
  const {delivery, optOut, erasedId} = facts;
  const where = {userId: optOut.userId};
  assert.equal((await store.shop.newsletterPreference.findUniqueOrThrow({where})).subscribed, true);
  // No consumer runs here. Repeat the entire operation after a simulated lost acknowledgement.
  for (const changed of [1, 0]) {
    await store.provisioner.$transaction(async tx => {
      assert.equal((await tx.session.deleteMany({})).count, 2 * changed);
      assert.equal((await tx.verification.deleteMany({})).count, 2 * changed);
      const pending = await tx.orderNotification.updateMany({
        where: {orderId: delivery.orderId, deliveredAt: null}, data: {deliveredAt: delivery.deliveredAt}
      });
      assert.equal(pending.count, changed);
      const preference = await tx.newsletterPreference.updateMany({
        where: {...where, subscribed: true}, data: {subscribed: false, updatedAt: optOut.updatedAt}
      });
      assert.equal(preference.count, changed);
      assert.equal((await tx.user.deleteMany({where: {id: erasedId}})).count, changed);
    });
    assert.deepEqual(await store.shop.newsletterPreference.findUniqueOrThrow({where}), optOut);
    assert.equal(await store.shop.newsletterPreference.count({where: {userId: erasedId}}), 0);
  }
  console.log('PASSED restored opt-out, erasure and credential invalidation on initial reconciliation and retry');
}

// Compare every catalog and content row across the dump without reseeding the restored database.
async function catalogDigest(store: Store) {
  const tables = ['Category', 'CategoryTranslation', 'AttributeDefinition', 'AttributeDefinitionTranslation',
    'AttributeValue', 'AttributeValueTranslation', 'Product', 'ProductTranslation', 'ProductVariant', 'ProductMedia',
    'ProductMediaTranslation', 'ProductAttribute', 'ContentPage', 'ContentPageTranslation', 'ContentPageLink',
    'Collection', 'CollectionProduct', 'CollectionTranslation', 'Promotion', 'PromotionTranslation',
    'VariantMarkdown', 'ExchangeRate', 'Coupon'];
  const rows = [];
  for (const table of tables) {
    const result = await store.owner.query(`
      SELECT count(*) AS n, md5(string_agg(to_jsonb(t)::text, ',' ORDER BY to_jsonb(t)::text)) AS digest
      FROM "${table}" t`);
    rows.push(result.rows[0]);
  }
  return rows;
}

async function recover(cluster: Cluster, source: Store, proof: ReceiptProof) {
  for (const buyer of [proof.survivor, proof.erased]) {
    await setNewsletterPreference(source.shop, buyer.userId, true);
  }
  const before = await catalogDigest(source);
  const baseCommit = execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
  const migrations = await migrationManifest();
  const snapshot = performance.now();
  const cutoff = Date.now();
  const dump = cluster.backup();
  const manifest = describeBackup(dump, cutoff, baseCommit, migrations);
  const archive = Buffer.from(dump);
  dump.fill(0);
  const facts = await postSnapshot(source, proof);
  // A harmless write after the snapshot provides a measurable loss boundary.
  await source.provisioner.storeSetting.create({data: {key: 'after-backup', value: true}});
  const incident = performance.now();
  const restored = connections(cluster, 'recovered');
  try {
    checkBackup(archive, manifest, Date.now(), baseCommit, await migrationManifest());
    cluster.restore(archive);
    await verifyLedger(restored.owner);
    assert.deepEqual(await catalogDigest(restored), before);
    await applyGrants(restored.owner);
    await verifyRuntime(restored.runtime);
    assert.equal(await restored.provisioner.storeSetting.count({where: {key: 'after-backup'}}), 0);
    assert.equal(await source.provisioner.storeSetting.count({where: {key: 'after-backup'}}), 1);
    assert.deepEqual(await readExchangeRate(restored.shop), await readExchangeRate(source.shop));
    await verifyOrders(restored.shop, proof);
    await reconcile(restored, facts);
    await verifyRecovery(restored.shop, proof);
    const recoveryMs = Math.ceil(performance.now() - incident);
    const snapshotAgeMs = Math.ceil(incident - snapshot);
    assert.ok(recoveryMs <= 8 * 3600_000 && snapshotAgeMs <= 24 * 3600_000);
    console.log('PASSED synthetic restore', {bytes: archive.length, snapshotAgeMs, recoveryMs, lostTestMarkers: 1});
  } finally {
    archive.fill(0);
    await restored.close();
  }
}

async function rehearse(cluster: Cluster, mode: 'full' | 'backup') {
  const source = connections(cluster, 'fresh');
  try {
    await migrate(source.owner, source.ownerUrl, 'empty');
    if (mode === 'backup') {
      await provisionCatalog(source.provisioner, true, 'hosted');
      const orders = await prepareOrders(source.shop);
      await recover(cluster, source, orders);
      return;
    }
    await overlap(cluster, source.owner);
    await verifyRuntime(source.runtime);
    assert.equal(await reserve(source.shop, 'fixture', [['rehearsal', 'fixture', 1, 60]]), null);
    assert.equal((await reserve(source.shop, 'fixture', [['rehearsal', 'fixture', 1, 60]]))?.code, 'RATE_LIMITED');
    console.log('PASSED runtime role, shared limits and denials');
    const counts = await provisionCatalog(source.provisioner, true, 'hosted');
    console.log('PASSED bilingual catalog with only the example review author', counts);
    const orders = await prepareOrders(source.shop);
    // Inspect a future cutoff without changing the clock, active logins or either receipt.
    assert.deepEqual(await reviewExpiredAuth(source.shop, new Date()), {sessions: 0, verifications: 0});
    assert.deepEqual(await reviewExpiredAuth(source.shop, new Date(Date.now() + 48 * 3600_000)), {sessions: 2, verifications: 2});
    await verifyOrders(source.shop, orders);
    console.log('PASSED read-only expiry review with both order retries preserved');
    await setManualRate(source.provisioner, '41.25');
    const other = await source.provisioner.productVariant.findFirstOrThrow({where: {id: {not: orders.initial.id}}});
    await source.provisioner.productVariant.update({where: {id: other.id}, data: {priceUsdCents: {increment: 1}}});
    await migrate(source.owner, source.ownerUrl, 'replay');
    assert.equal((await provisionCatalog(source.provisioner, false, 'hosted')).fxVersion, counts.fxVersion + 1);
    await verifyOrders(source.shop, orders);
    console.log('PASSED replay with two orders, stock changes and a newer manual rate');
    await deadlines(source);
    await exhaustPool(source.runtime);
    await recover(cluster, source, orders);
    await upgrade(cluster);
  } finally {await source.close();}
}

withCluster(rehearse).then(() => console.log('PASSED isolated PostgreSQL rehearsal and container cleanup')).catch(error => {
  // Keep provider details, generated credentials, customer data and raw query parameters out of logs.
  const code = typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'ERROR';
  const location = error.stack?.match(/rehearsal\/[a-z-]+\.ts:\d+/)?.[0] ?? 'startup';
  console.error('FAILED PostgreSQL rehearsal', code, location);
  process.exitCode = 1;
});
