import {describe, expect, it} from 'vitest';
import {localSocket, publishedPort, rehearsalMode, runtimeConnections} from '../../scripts/rehearsal/cluster';
import {backupPlan, checkBackup, describeBackup} from '../../scripts/rehearsal/backup';
import {prismaPoolConfig, storefrontPoolLimits} from '../../src/server/db/pool-config';

describe('disposable database rehearsal boundaries', () => {
  it('accepts only the full rehearsal or the local backup exercise', () => {
    expect(rehearsalMode([])).toBe('full');
    expect(rehearsalMode(['--backup-only'])).toBe('backup');
    expect(() => rehearsalMode(['--backup-only', 'extra'])).toThrow();
    expect(() => rehearsalMode(['--upload'])).toThrow();
  });

  it('uses only a local Docker socket and one ephemeral IPv4 loopback binding', () => {
    expect(localSocket('unix:///var/run/docker.sock')).toBe('unix:///var/run/docker.sock');
    expect(localSocket('npipe:////./pipe/docker_engine')).toBe('npipe:////./pipe/docker_engine');
    expect(publishedPort('127.0.0.1:49601')).toBe(49601);
    for (const remote of ['tcp://localhost:2375', 'ssh://other.example', 'unix://remote/socket', '']) {
      expect(() => localSocket(remote)).toThrow();
    }
    for (const binding of ['0.0.0.0:49152', '127.0.0.1:5432', '127.0.0.1:56432', '127.0.0.1:56433',
      '127.0.0.1:0', '127.0.0.1:65536', '127.0.0.1:55555\n127.0.0.1:55556']) {
      expect(() => publishedPort(binding)).toThrow();
    }
  });

  it('keeps six full processes per revision within the runtime role budget', () => {
    expect(storefrontPoolLimits).toEqual({max: 5, connectionTimeoutMillis: 5000, idleTimeoutMillis: 10000});
    expect(2 * 6 * storefrontPoolLimits.max).toBe(runtimeConnections);
    const remote = prismaPoolConfig('postgresql://db.example.test/store_preview?sslmode=verify-full', storefrontPoolLimits);
    expect(remote).toMatchObject({...storefrontPoolLimits, pipeline: true, enableChannelBinding: true});
    expect(prismaPoolConfig('postgresql://localhost/db').enableChannelBinding).toBe(false);
  });
});

describe('offline GitLab schedule and B2 retention scenario', () => {
  const day = 86_400_000;
  const start = Date.UTC(2026, 11, 1);
  const bytes = 223_680;
  const snapshot = {state: 'visible', createdAt: start, bytes} as const;
  const usage = {runnerMinutes: 61 * 4, nextMinutes: 4, storedElsewhere: 0, nextBytes: bytes,
    downloads: 0, nextDownload: bytes, averageStorage: 14 * bytes};

  it('retries on the first missed slot and escalates at the recovery deadline', () => {
    const plan = (elapsed: number) => backupPlan(start + elapsed, start, [snapshot], usage);
    expect(plan(0)).toMatchObject({nextSlot: start + day / 2, retryDue: false, recoveryOverdue: false});
    expect(plan(day / 2)).toMatchObject({nextSlot: start + day, retryDue: true, recoveryOverdue: false});
    expect(plan(day).recoveryOverdue).toBe(true);
    expect(backupPlan(start, null, [snapshot], usage).recoveryOverdue).toBe(true);
    expect(backupPlan(start, start, [{...snapshot, state: 'incomplete'}], usage).retryDue).toBe(true);
  });

  it('counts hidden and unfinished versions and flags the last day before expiry', () => {
    const versions = [{...snapshot, state: 'hidden' as const}, {...snapshot, state: 'incomplete' as const}];
    const check = (days: number) => backupPlan(start + days * day, null, versions, {...usage, storedElsewhere: 10_000_000_000 - 2 * bytes});
    expect(check(5)).toMatchObject({retention: 'within-window', uploadFits: false});
    expect(check(6).retention).toBe('escalate');
    expect(check(7).retention).toBe('overdue');
  });

  it('budgets the 62nd run separately from additional jobs and restore downloads', () => {
    const plan = (extra: Partial<typeof usage>) => backupPlan(start, start, [snapshot], {...usage, ...extra});
    expect(plan({})).toMatchObject({runnerFits: true, uploadFits: true, retrievalFits: true});
    expect(plan({runnerMinutes: 397, downloads: 42 * bytes})).toMatchObject({runnerFits: false, retrievalFits: false});
    expect(() => plan({nextBytes: -1})).toThrow();
    expect(() => plan({averageStorage: NaN})).toThrow();
  });

  it('checks the separate manifest before a restore and rejects a changed copy or source', () => {
    const dump = Buffer.from('PGDMP-test-fixture');
    const commit = 'a'.repeat(40);
    const migrations = [{name: 'example', checksum: 'c'.repeat(64)}];
    const manifest = describeBackup(dump, start, commit, migrations);
    const check = (input: Buffer, incident = start) => checkBackup(input, manifest, incident, commit, migrations);
    expect(() => check(Buffer.from(dump), start + day)).not.toThrow();
    expect(() => check(dump, start + day + 1)).toThrow();
    expect(() => check(dump, start - 1)).toThrow();
    expect(() => check(dump.subarray(0, -1))).toThrow();
    expect(() => check(Buffer.from('PGDMP-test-Fixture'))).toThrow();
    expect(() => checkBackup(dump, manifest, start, 'b'.repeat(40), migrations)).toThrow();
    migrations[0].checksum = 'd'.repeat(64);
    expect(() => check(dump)).toThrow();
  });
});
