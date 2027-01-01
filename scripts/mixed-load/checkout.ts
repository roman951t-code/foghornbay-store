import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {readFile, unlink} from 'node:fs/promises';
import {setTimeout as wait} from 'node:timers/promises';
import type {Client} from 'pg';
import type {Batch, Job} from './server';
import {round} from './metrics';

const address = {countryCode: 'UA', city: 'Demo City', addressLine1: '1 Sample Street'};
export type Variant = {id: string; stock: number; markdown: number};
type Buyer = {email: string; id: string; headers: Record<string, string>};
type Reply = Awaited<ReturnType<Batch>>[number];

function json(reply: Reply, expected = 200) {
  assert.equal(reply.sample.status, expected, 'Unexpected HTTP status on ' + reply.sample.route);
  return JSON.parse(reply.data);
}

export async function signIn(sql: Client, batch: Batch): Promise<Buyer[]> {
  const emails = Array.from({length: 3}, () => randomUUID() + '@example.test');
  const sent = await batch(emails.map(email => ({route: 'login', path: '/api/auth/email-otp/send-verification-otp',
    body: {email, type: 'sign-in'}})));
  sent.forEach(reply => json(reply));
  const jobs = await Promise.all(emails.map(async email => {
    const file = '.local/auth-inbox/sign-in-' + createHash('sha256').update('sign-in:' + email).digest('hex') + '.json';
    const otp = JSON.parse(await readFile(file, 'utf8')).code;
    await unlink(file);
    return {route: 'login', path: '/api/auth/sign-in/email-otp', body: {email, otp}};
  }));
  const signed = await batch(jobs);
  const buyers = [];
  for (const [i, reply] of signed.entries()) {
    json(reply);
    const cookie = reply.cookies.find(c => c.includes('session_token='))?.split(';')[0];
    assert.ok(cookie, 'Expected a local test session');
    const email = emails[i];
    const {rows: [buyer]} = await sql.query(`UPDATE "Customer" c SET "firstName"='Demo', "lastName"='Buyer', "orderEmail"=$1
      FROM "User" u WHERE c."userId"=u.id AND u.email=$1 RETURNING c.id,u.id AS owner`, [email]);
    await sql.query('INSERT INTO "Cart" ("customerId") VALUES ($1) ON CONFLICT DO NOTHING', [buyer.id]);
    await sql.query(`INSERT INTO "CustomerAddress" ("customerId","countryCode",city,"addressLine1")
      VALUES ($1,$2,$3,$4)`, [buyer.id, address.countryCode, address.city, address.addressLine1]);
    buyers.push({id: buyer.id, email, headers: {cookie, 'x-checkout-user': buyer.owner}});
  }
  return buyers;
}

// Each step can share a burst with four independent reads.
export async function checkout(sql: Client, buyer: Buyer, variant: string, couponCode: string | null) {
  await sql.query('INSERT INTO "CartLine" ("customerId","variantId",quantity) VALUES ($1,$2,1)', [buyer.id, variant]);
  const {headers} = buyer;
  const base = {route: 'quote', path: '/api/checkout/quote', headers};
  let job: Job = {...base, body: {kind: 'review', locale: 'en'}};
  const key = randomUUID();
  return {
    get job() {return job;},
    advance(reply: Reply, step: number) {
      const quote = json(reply);
      const seen = {id: quote.id, revision: quote.revision};
      if (step === 0) job = {...base, body: {kind: 'edit', locale: 'en', seen, changes: {address, couponCode}}};
      else if (step === 1) job = {...base, body: {kind: 'confirm', locale: 'en', seen, terms: true, privacy: true}};
      else {
        assert.equal(quote.confirmed, true);
        assert.equal(quote.couponCode, couponCode);
        job = {route: 'order', path: '/api/checkout', headers: {...headers, 'idempotency-key': key},
          body: {quoteId: seen.id, quoteRevision: seen.revision, recipientName: 'Demo Buyer', contactEmail: buyer.email}};
      }
    }
  };
}

export async function race(sql: Client, batch: Batch, buyers: Buyer[], items: [Variant, Variant], coupon: boolean) {
  const variants = items.map(item => item.id);
  const code = coupon ? 'LAST' : null;
  if (coupon) await sql.query(`INSERT INTO "Coupon" (code,currency,"fixedMinor","maxUses") VALUES ('LAST','USD',50,1)`);
  else await sql.query('UPDATE "ProductVariant" SET stock=1 WHERE id=$1', [variants[0]]);
  const stock = async () => Number((await sql.query('SELECT sum(stock) FROM "ProductVariant" WHERE id=ANY($1::uuid[])', [variants])).rows[0].sum);
  const initial = await stock();
  const pair: Awaited<ReturnType<typeof checkout>>[] = [];
  for (const [i, buyer] of buyers.entries()) pair.push(await checkout(sql, buyer, variants[i], code));
  for (let step = 0; step < 3; step++) {
    const replies = await batch(pair.map(p => p.job));
    replies.forEach((reply, i) => pair[i].advance(reply, step));
  }

  // Hold only a row in this disposable database until both placements are waiting.
  await sql.query('BEGIN');
  const waiting = async () => {
    try {
      if (coupon) await sql.query(`SELECT code FROM "Coupon" WHERE code='LAST' FOR UPDATE`);
      else await sql.query('SELECT id FROM "ProductVariant" WHERE id=$1 FOR UPDATE', [variants[0]]);
      const start = performance.now();
      while (performance.now() - start < 3000) {
        const locks = await sql.query(`SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname=current_database() AND wait_event_type='Lock'`);
        if (locks.rows[0].n >= 2) return;
        await sql.query('SELECT pg_stat_clear_snapshot()');
        await wait(10);
      }
      throw new Error('Expected two contenders');
    } finally {await sql.query('ROLLBACK');}
  };
  const [, results] = await Promise.all([waiting(), batch(pair.map(p => p.job))]);
  assert.deepEqual(results.map(r => r.sample.status).sort(), [201, 409]);
  const winner = results.findIndex(r => r.sample.status === 201);
  assert.equal(json(results[1 - winner], 409).code, coupon ? 'COUPON_INVALID' : 'OUT_OF_STOCK');
  const placed = json(results[winner], 201);
  const request = pair[winner].job;
  const [retry, changed] = await batch([request, {...request, body: {...request.body, recipientName: 'Changed'}}]);
  assert.equal(json(retry).orderId, placed.orderId);
  assert.equal(json(changed, 409).code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(await stock(), initial - 1);
  const {rows: effects} = await sql.query(`SELECT o.id, o."customerId", q."couponCode", q."couponDiscountMinor"::int AS coupon,
    i."discountMinor"::int AS markdown, o."discountMinor"::int AS discount,
    p.status, n."orderId" IS NOT NULL AS notified FROM "Order" o
    LEFT JOIN "CheckoutItem" i ON i."orderId"=o.id
    LEFT JOIN "CheckoutQuote" q ON q.id=o."quoteId"
    LEFT JOIN "OrderNotification" n ON n."orderId"=o.id LEFT JOIN "OrderPayment" p ON p."orderId"=o.id
    WHERE o."idempotencyKey"=ANY($1::text[])`, [pair.map(p => p.job.headers!['idempotency-key'])]);
  const markdown = items[winner].markdown;
  const saving = coupon ? 50 : 0;
  assert.deepEqual(effects, [{id: placed.orderId, customerId: buyers[winner].id, couponCode: code,
    coupon: saving, markdown, discount: markdown + saving, status: 'PENDING', notified: true}]);
  // Both races reuse the two local sign-ins. Only the losing cart still has its line.
  const cart = await sql.query('DELETE FROM "CartLine" WHERE "customerId"=ANY($1::uuid[]) RETURNING "customerId"', [buyers.map(b => b.id)]);
  assert.equal(cart.rowCount, 1);
  assert.equal(cart.rows[0].customerId, buyers[1 - winner].id);
  return results.map(({sample: s}) => ({status: s.status, ms: round(s.ms), tx: s.transactions, errors: s.errors}));
}

export async function recovery(sql: Client, batch: Batch) {
  const health = {route: 'ready', path: '/api/health'};
  await sql.query('BEGIN');
  let blocked;
  try {
    await sql.query('LOCK TABLE "RequestWindow" IN ACCESS EXCLUSIVE MODE');
    const [failure, live] = await batch([health, {route: 'live', path: '/api/live'}]);
    const refused = json(failure, 503);
    assert.ok(refused.code === 'UNAVAILABLE' || refused.status === 'unavailable', 'Expected unavailable readiness');
    assert.equal(json(live).status, 'ok');
    assert.equal(live.sample.statements, 0);
    blocked = round(failure.sample.ms);
  } finally {await sql.query('ROLLBACK');}
  const start = performance.now();
  for (let probe = 0; probe < 2; probe++) assert.equal(json((await batch([health]))[0]).database, 'ready');
  return {blocked, recovered: round(performance.now() - start)};
}
