import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {Pool} from 'pg';
import {childEnv} from './cluster';
import {migrationManifest, previous, source} from '../lib/catalog-migrations';

type Migration = {name: string; checksum: string};
export async function verifyLedger(pool: Pool, expected?: Migration[]) {
  const {rows} = await pool.query('SELECT migration_name AS name, checksum, finished_at, rolled_back_at FROM _prisma_migrations ORDER BY migration_name');
  assert.ok(rows.every(row => row.finished_at && !row.rolled_back_at));
  assert.deepEqual(rows.map(({name, checksum}) => ({name, checksum})), expected ?? await migrationManifest());
}

export async function applyGrants(pool: Pool) {
  await pool.query(await readFile('scripts/rehearsal/runtime.sql', 'utf8'));
}

// A separate session owns the release lock across both CLI commands and grant installation.
export async function migrate(owner: Pool, url: string, stage: 'empty' | 'previous' | 'upgrade' | 'replay') {
  const all = await migrationManifest();
  const baseline = all.slice(0, all.findIndex(entry => entry.name === previous) + 1);
  const expected = stage === 'previous' ? baseline : all;
  const lock = await owner.connect();
  const tryLock = 'SELECT pg_try_advisory_lock(68068, 1) AS acquired';
  try {
    assert.equal((await lock.query(tryLock)).rows[0].acquired, true);
    assert.equal((await owner.query(tryLock)).rows[0].acquired, false);
    if (stage === 'upgrade' || stage === 'replay') {
      await verifyLedger(owner, stage === 'upgrade' ? baseline : all);
    } else {
      assert.equal((await owner.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'")).rows[0].n, 0);
    }
    await mkdir('.local', {recursive: true});
    const dir = await mkdtemp('.local/rehearsal-');
    try {
      // Feed the real Prisma CLI a private prefix of the committed history for the populated upgrade.
      await cp('prisma/schema.prisma', join(dir, 'schema.prisma'));
      await mkdir(join(dir, 'migrations'));
      for (const name of ['migration_lock.toml', ...expected.map(row => row.name)]) {
        await cp(join(source, name), join(dir, 'migrations', name), {recursive: true});
      }
      const config = join(dir, 'prisma.config.ts');
      await writeFile(config, "import {defineConfig} from 'prisma/config';\n" +
        "export default defineConfig({schema: 'schema.prisma', migrations: {path: 'migrations'}, datasource: {url: process.env.DATABASE_URL}});\n");
      for (const operation of ['deploy', 'status']) {
        const result = spawnSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', operation, '--config', config],
          {env: {...childEnv, DATABASE_URL: url}, timeout: 90_000});
        assert.equal(result.status, 0, 'Prisma migrate ' + operation + ' failed');
      }
    } finally {await rm(dir, {recursive: true, force: true});}
    await verifyLedger(owner, expected);
    await applyGrants(owner);
    console.log('PASSED migrations', stage, expected.length, expected.at(-1)!.name);
  } finally {lock.release(true);}
}
