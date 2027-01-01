import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import type {Client} from 'pg';
import {assertLocalBuild, disposableCatalog} from './fixture';
import {limits, summary, traffic, withinBudget, type Sample} from './metrics';
import {plans} from './plans';
import {inventory, probes, resultSlugs, termProbes, type Probe, type Product} from './search-cases';
import {productionServer, type Batch} from './server';

const rounds = 40;
let stage = 'preflight';

async function check(batch: Batch, group: Probe[]) {
  const replies = await batch(group);
  for (const [i, {sample, data}] of replies.entries()) {
    const probe = group[i];
    stage = probe.planKey + '/http-' + sample.status;
    assert.equal(sample.status, 200);
    assert.ok(sample.statements && sample.waits.length && sample.bytes > 0 && !sample.errors.length && sample.peak <= 5);
    stage = probe.planKey + '/identity';
    assert.deepEqual(resultSlugs(probe, data), probe.expected);
  }
  return replies;
}

// Hide known visible suggestions and listing rows only after the timed window.
async function unpublished(sql: Client, batch: Batch, rows: Product[]) {
  const previous = termProbes(rows, 'description');
  const hidden = new Set(previous.map(p => p.expected[0]));
  const update = await sql.query('UPDATE "Product" SET status = \'DRAFT\' WHERE slug = ANY($1::text[])', [[...hidden]]);
  assert.equal(update.rowCount, hidden.size);
  const current = termProbes(rows.filter(p => !hidden.has(p.slug)), 'description');
  await check(batch, current);
  return {hidden: hidden.size, checked: current.length};
}

async function main() {
  assert.ok(process.argv.length === 3 && ['84', '1000'].includes(process.argv[2]));
  await assertLocalBuild();
  const size = Number(process.argv[2]);
  stage = 'fixture';
  await disposableCatalog(size, async (sql, url) => {
    const rows = await inventory(sql, size);
    const groups = probes(rows);
    const all = groups.flat();
    const keys = all.map(p => p.planKey);
    assert.equal(new Set(keys).size, 20);
    stage = 'server';
    await productionServer(url, async (batch, traces) => {
      const warmup: Sample[] = [];
      for (const group of groups) {
        const replies = await check(batch, group);
        warmup.push(...replies.map(r => r.sample));
      }
      console.log('Search load checked all warm-up responses', size);
      const samples: Sample[] = [];
      const starts: number[] = [];
      const hash = createHash('sha256');
      for (let i = 0; i < rounds; i++) {
        const group = groups[i % groups.length];
        const replies = await check(batch, group);
        for (const [index, reply] of replies.entries()) {
          starts.push(reply.start);
          samples.push(reply.sample);
          const {planKey, total, expected} = group[index];
          hash.update(JSON.stringify([planKey, total, expected]));
        }
      }
      const rate = traffic(starts, performance.now());
      const routes = (['search', 'filter', 'category'] as const).map(route => {
        const selected = samples.filter(s => s.route === route);
        return {route, ...summary(selected), passed: withinBudget(selected, limits[route])};
      });
      const cases = all.map(({planKey, total, route}) => {
        const selected = samples.filter(s => s.planKey === planKey);
        assert.equal(selected.length, rounds / groups.length);
        return {planKey, total, ...summary(selected), passed: withinBudget(selected, limits[route])};
      });
      stage = 'plans';
      const explain = await plans(sql, traces.statements, keys);
      stage = 'publication';
      const control = await unpublished(sql, batch, rows);
      const passed = [...routes, ...cases].every(s => s.passed);
      const report = {size, ...rate, passed, identities: hash.digest('hex'), control,
        warmup: warmup.map(s => ({planKey: s.planKey, ...summary([s])})), routes, cases, explain};
      stage = 'report';
      await mkdir('.local', {recursive: true});
      await writeFile('.local/search-' + size + '.json', JSON.stringify(report, null, 2) + '\n');
      console.log('Search load', size, passed ? 'PASSED' : 'FAILED', rate, routes.map(s => [s.route, s.p95]));
      assert.ok(passed);
    });
  });
}

main().catch(error => {
  const code = /^[A-Z0-9_]{1,24}$/.test(error?.code) ? error.code : 'UNKNOWN';
  console.error('Search load stopped', stage, code);
  process.exitCode = 1;
});
