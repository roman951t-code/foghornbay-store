import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import type {Client} from 'pg';
import uk from '../../prisma/fixtures/demo/catalog.uk.json';
import {checkout, race, recovery, signIn, type Variant} from './checkout';
import {assertLocalBuild, disposableCatalog} from './fixture';
import {plans} from './plans';
import {limits, listingHeading, summary, traffic, withinBudget, type Sample} from './metrics';
import {productionServer, type Batch, type Job} from './server';

const category = '/c/electronics';
const localized = '/uk/c/' + encodeURIComponent(uk.categories.electronics.slug);
const rounds = 40;

function browsing(slug: string, i: number): Job[] {
  const path = i % 2 ? localized : category;
  return [
    {route: 'category', path: path + '?page=' + (1 + (i >> 1) % 2)},
    {route: 'filter', path: path + '?inStock=1&sort=price-asc&attr.connection=bluetooth'},
    {route: 'product', path: (i % 2 ? '/uk' : '') + '/p/' + slug + '?reviewPage=2'},
    {route: 'search', path: '/api/catalog/search?q=arco&locale=' + (i % 2 ? 'uk' : 'en')}
  ];
}

function check(reply: Awaited<ReturnType<Batch>>[number]) {
  const {sample: s, data} = reply;
  if (s.status >= 400) console.log('Probe failed', s.route, s.status, s.statements);
  assert.equal(s.status, s.route === 'order' ? 201 : 200, 'Unexpected status on ' + s.route);
  assert.ok(s.statements > 0 && s.waits.length && s.bytes > 0, 'Missing database sample on ' + s.route);
  if (s.route === 'category' || s.route === 'filter') assert.ok(data.includes('data-product=') && listingHeading(data));
  if (s.route === 'product') assert.ok(data.includes('Fixture review ') && !data.includes('Fixture review 24.'));
  if (s.route === 'home') assert.ok(data.includes('data-product='));
  if (s.route === 'search') assert.ok(JSON.parse(data).products.length);
  if (s.route === 'order') assert.ok(JSON.parse(data).orderId);
}

async function measure(sql: Client, batch: Batch, slug: string, statements: Map<string, {text: string; values: unknown[]}>) {
  const [cold] = await batch([{route: 'category', path: category}]);
  check(cold);
  console.log('Cold', JSON.stringify(summary([cold.sample])));
  const localizedReplies = await batch([...browsing(slug, 1), {route: 'home', path: '/uk'}]);
  localizedReplies.forEach(check);
  const buyers = await signIn(sql, batch);
  console.log('Plans', JSON.stringify(await plans(sql, statements, ['category', 'filter', 'search'])));
  // These single-unit USD orders can combine a fixture markdown with a coupon.
  const {rows} = await sql.query<Variant>(`SELECT v.id, v.stock,
    round(v."priceUsdCents"::numeric * coalesce(m."basisPoints", 0) / 10000)::int AS markdown
    FROM "ProductVariant" v LEFT JOIN "VariantMarkdown" m ON m."variantId" = v.id
    WHERE v.stock >= 8 ORDER BY v.sku LIMIT 4`);
  assert.equal(rows.length, 4);
  const home = {route: 'home', path: '/'};
  (await batch([...browsing(slug, 0), home])).forEach(check);
  console.log('Stage warmup');
  let flow = await checkout(sql, buyers[0], rows[0].id, 'DEMO5');
  for (let step = 0; step < 4; step++) {
    const [reply] = await batch([flow.job]);
    check(reply);
    if (step < 3) flow.advance(reply, step);
  }
  const samples: Sample[] = [];
  const fingerprint = createHash('sha256');
  const starts: number[] = [];
  for (let i = 0; i < rounds; i++) {
    const step = i % 8;
    if (!step) flow = await checkout(sql, buyers[0], rows[0].id, 'DEMO5');
    const jobs = [...browsing(slug, i), step < 4 ? flow.job : {...home, path: step % 2 ? '/uk' : '/'}];
    const replies = await batch(jobs);
    starts.push(...replies.map(r => r.start));
    for (const reply of replies) {
      check(reply);
      samples.push(reply.sample);
      if (['category', 'filter', 'home'].includes(reply.sample.route)) {
        const html = reply.data;
        const cards = [...html.matchAll(/data-product="([^"]+)"/g)].map(m => m[1]);
        const total = listingHeading(html);
        const links = [...html.matchAll(/rel="(prev|next|canonical)"[^>]*href="([^"]+)"/g)].map(m => m[2].replace(/^http:\/\/localhost:\d+/, ''));
        if (reply.sample.route !== 'home') assert.ok(total && cards.length && links.length, 'Incomplete category response');
        fingerprint.update(JSON.stringify({cards, total, links}));
      }
    }
    if (step < 3) flow.advance(replies[4], step);
  }
  const rate = traffic(starts, performance.now());
  const reports = Object.entries(limits).map(([route, limit]) => {
    const group = samples.filter(s => s.route === route);
    console.log('Result', route, JSON.stringify(summary(group)));
    return withinBudget(group, limit);
  });
  console.log('Report', JSON.stringify({...rate,
    hash: fingerprint.digest('hex'), withinBudget: reports.every(Boolean)}));
  console.log('Stage order totals');
  const {rows: [effect]} = await sql.query(`SELECT count(o.id)::int AS orders, sum(o."discountMinor")::int AS discounts,
    sum(q."couponDiscountMinor")::int AS coupons, sum(i."discountMinor")::int AS markdowns,
    (SELECT stock FROM "ProductVariant" WHERE id=$1) AS remaining FROM "Order" o
    JOIN "CheckoutQuote" q ON q.id=o."quoteId" JOIN "CheckoutItem" i ON i."orderId"=o.id
    JOIN "OrderNotification" n ON n."orderId"=o.id`, [rows[0].id]);
  const expected = 1 + rounds / 8;
  const markdowns = expected * rows[0].markdown;
  const coupons = expected * 500;
  assert.deepEqual(effect, {orders: expected, discounts: markdowns + coupons, coupons, markdowns, remaining: rows[0].stock - expected});
  console.log('Stage races');
  console.log('Probe stock', JSON.stringify(await race(sql, batch, buyers.slice(1, 3), [rows[1], rows[1]], false)));
  console.log('Probe coupon', JSON.stringify(await race(sql, batch, buyers.slice(1), [rows[2], rows[3]], true)));
  console.log('Probe recovery', JSON.stringify(await recovery(sql, batch)));
  assert.ok(reports.every(Boolean), 'Outside agreed budget');
}

async function main() {
  const size = Number(process.argv[2]);
  assert.ok(process.argv.length === 3 && ['42', '84', '1000'].includes(process.argv[2]), 'Expected 42, 84 or 1000');
  await assertLocalBuild();
  await disposableCatalog(size, async (sql, url, slug) => {
    await productionServer(url, async (batch, traces) => {
      await measure(sql, batch, slug, traces.statements);
    });
  });
}
main().catch(error => {
  // Keep connection strings, cookies, SQL parameters and response bodies out of failure reports.
  const code = /^[A-Z0-9_]{1,24}$/.test(error?.code) ? error.code : 'UNKNOWN';
  console.error('Stopped mixed load', code, 'Check local prerequisites and the last completed stage.');
  process.exitCode = 1;
});
