import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import type {migrationManifest} from '../lib/catalog-migrations';

const hour = 3_600_000;
const day = 24 * hour;
type Migrations = Awaited<ReturnType<typeof migrationManifest>>;
type Version = {createdAt: number; bytes: number; state: 'visible' | 'hidden' | 'incomplete'};

// Offline planning assumptions only. Count every version against storage, even after hiding.
export function backupPlan(now: number, lastVerified: number | null, versions: Version[], usage: {
  runnerMinutes: number; nextMinutes: number; storedElsewhere: number; nextBytes: number;
  downloads: number; nextDownload: number; averageStorage: number;
}) {
  for (const n of [now, ...Object.values(usage)]) assert.ok(Number.isSafeInteger(n) && n >= 0);
  assert.ok(lastVerified === null || (Number.isSafeInteger(lastVerified) && lastVerified >= 0 && lastVerified <= now));
  let stored = usage.storedElsewhere;
  let oldest = 0;
  for (const version of versions) {
    assert.ok(Number.isSafeInteger(version.bytes) && version.bytes >= 0);
    assert.ok(Number.isSafeInteger(version.createdAt) && version.createdAt >= 0 && version.createdAt <= now);
    stored += version.bytes;
    oldest = Math.max(oldest, now - version.createdAt);
  }
  const available = versions.some(v => v.createdAt === lastVerified && v.state === 'visible' && v.bytes > 0);
  const age = lastVerified === null || !available ? Infinity : now - lastVerified;
  return {
    // Both planned slots are UTC. A green job without a verified copy never resets the clock.
    nextSlot: (Math.floor(now / (12 * hour)) + 1) * 12 * hour,
    retryDue: age >= 12 * hour,
    recoveryOverdue: age >= day,
    retention: oldest >= 7 * day ? 'overdue' : oldest >= 6 * day ? 'escalate' : 'within-window',
    runnerFits: usage.runnerMinutes + usage.nextMinutes <= 400,
    uploadFits: stored + usage.nextBytes <= 10_000_000_000,
    retrievalFits: usage.downloads + usage.nextDownload <= 3 * usage.averageStorage
  };
}

function digest(archive: Buffer) {
  return createHash('sha256').update(archive).digest('hex');
}

// This is a disposable local dump. No encryption, signing, persistent storage or remote client.
export function describeBackup(archive: Buffer, cutoff: number, baseCommit: string, migrations: Migrations) {
  assert.match(baseCommit, /^[0-9a-f]{40}$/);
  assert.equal(archive.subarray(0, 5).toString(), 'PGDMP');
  assert.ok(Number.isSafeInteger(cutoff) && cutoff > 0 && migrations.length);
  return {cutoff, baseCommit, migrations: structuredClone(migrations), bytes: archive.length, sha256: digest(archive)};
}

export function checkBackup(archive: Buffer, manifest: ReturnType<typeof describeBackup>, incident: number,
  expectedCommit: string, migrations: Migrations) {
  assert.ok(manifest.cutoff <= incident && incident - manifest.cutoff <= day, 'No usable recovery point');
  assert.deepEqual(describeBackup(archive, manifest.cutoff, expectedCommit, migrations), manifest,
    'Archive, source or migration mismatch');
}
