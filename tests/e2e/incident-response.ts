import assert from 'node:assert/strict';
import type {Client} from 'pg';
import type {Page} from 'playwright-core';
import {incidentMonitor, probeReady, probes} from '../../scripts/operations/alerts';

// Only the disposable runner may exercise this fault. No monitoring SDK or provider is involved.
export async function rehearseIncident(shopper: Page, sql: Client, email: string, key: string) {
  const origin = new URL(shopper.url()).origin;
  assert.equal(origin, 'http://localhost:3146');
  const database = (await sql.query('SELECT current_database() AS name')).rows[0].name;
  assert.match(database, /^store_e2e_[a-f0-9]{32}$/);
  const target = {environment: 'preview', release: 'a'.repeat(40)} as const;
  const observe = incidentMonitor(target);
  const delivered: string[] = [];
  const visitor = await shopper.context().browser()!.newPage({baseURL: origin});
  const start = performance.now();
  const elapsed = () => Math.ceil(performance.now() - start);

  // Compress scheduled probe times, but measure real HTTP, database and operator steps.
  async function check(code: keyof typeof probes, slot: number, status: number) {
    const {path, interval} = probes[code];
    const response = await fetch(origin + path, {redirect: 'manual', signal: AbortSignal.timeout(7000)});
    assert.equal(response.status, status);
    const cache = response.headers.get('cache-control') ?? '';
    assert.match(cache, /no-store/);
    assert.match(response.headers.get('x-robots-tag') ?? '', /noindex/);
    const body = await response.json();
    if (status === 503) {
      assert.deepEqual(body, {code: 'UNAVAILABLE'});
      assert.equal(response.headers.get('retry-after'), '5');
    }
    const failed = !probeReady(code, response.status, cache, body);
    assert.equal(failed, status !== 200);
    const event = {...target, code, at: interval * slot, failed};
    const notice = observe(event);
    assert.equal(observe(event), null);
    if (notice) {
      assert.equal(notice.channel, 'preview-test');
      assert.equal(notice.code, 'READINESS_FAILED');
      delivered.push(notice.transition);
    }
  }

  try {
    await check('READINESS_FAILED', 0, 200);
    await sql.query('BEGIN');
    let detectedMs: number, pausedMs: number;
    try {
      await sql.query("SET LOCAL lock_timeout = '2s'");
      await sql.query('LOCK TABLE "RequestWindow" IN ACCESS EXCLUSIVE MODE');
      for (const slot of [1, 2, 3]) {
        await check('READINESS_FAILED', slot, 503);
        if (slot < 3) assert.deepEqual(delivered, []);
      }
      detectedMs = elapsed();
      assert.deepEqual(delivered, ['open']);
      await check('APP_UNAVAILABLE', 1, 200);

      // Simulate a provider maintenance gate only in the second browser context.
      await visitor.route('**/*', route => route.fulfill({
        status: 503, headers: {'Cache-Control': 'no-store', 'Retry-After': '300'}, body: 'Maintenance'
      }));
      const paused = await visitor.goto('/checkout');
      assert.ok(paused);
      assert.equal(paused.status(), 503);
      assert.equal(paused.headers()['retry-after'], '300');
      assert.equal(paused.headers()['cache-control'], 'no-store');
      pausedMs = elapsed();

      // The shopper still has an uncertain result. Read only aggregate facts for the same operation.
      const lookup = await sql.query(`SELECT count(*)::int AS orders,
        count(p."orderId") FILTER (WHERE p.status='PENDING')::int AS pending,
        count(n."orderId") FILTER (WHERE n."deliveredAt" IS NULL)::int AS queued
        FROM "Order" o JOIN "Customer" c ON c.id=o."customerId" JOIN "User" u ON u.id=c."userId"
        LEFT JOIN "OrderPayment" p ON p."orderId"=o.id LEFT JOIN "OrderNotification" n ON n."orderId"=o.id
        WHERE u.email=$1 AND o."idempotencyKey"=$2 AND o.operation='PLACE_ORDER' AND o.status='PLACED'`, [email, key]);
      assert.deepEqual(lookup.rows[0], {orders: 1, pending: 1, queued: 1});
      await check('READINESS_FAILED', 4, 503);
      assert.deepEqual(delivered, ['open']);
    } finally {await sql.query('ROLLBACK');}

    await check('READINESS_FAILED', 5, 200);
    assert.deepEqual(delivered, ['open']);
    await check('READINESS_FAILED', 6, 200);
    assert.deepEqual(delivered, ['open', 'recovered']);
    const recoveredMs = elapsed();
    await visitor.unrouteAll();
    assert.equal((await visitor.goto('/checkout'))?.status(), 200);
    console.log('PASSED local incident rehearsal', {detectedMs, pausedMs, recoveredMs, handbackMs: elapsed()});
  } finally {await visitor.close();}
}
