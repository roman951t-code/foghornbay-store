import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from 'pg';

const image = 'postgres:18.7-bookworm';
export const runtimeConnections = 60;
const secret = () => randomBytes(32).toString('hex');
type Database = 'fresh' | 'upgrade' | 'recovered';
type Role = 'store_migrator' | 'store_runtime';

// No Compose files, bind mounts, published credentials or input database URLs.
export const childEnv: NodeJS.ProcessEnv = {PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
  SystemRoot: process.env.SystemRoot, CI: 'true', NODE_ENV: 'test', CHECKPOINT_DISABLE: '1'};

function docker(args: string[], password?: string, input?: Buffer) {
  const result = spawnSync('docker', args, {input, timeout: 60_000, maxBuffer: 32 * 1024 * 1024,
    env: password ? {...childEnv, POSTGRES_PASSWORD: password} : childEnv});
  if (result.status !== 0) throw new Error('Docker operation failed');
  return result.stdout;
}

export function localSocket(endpoint: string) {
  assert.match(endpoint, /^(unix:\/\/\/[^\r\n]+|npipe:\/\/\/\/\.\/pipe\/[\w.-]+)$/);
  return endpoint;
}

export function publishedPort(binding: string) {
  const match = /^127\.0\.0\.1:(\d{1,5})$/.exec(binding);
  assert.ok(match);
  const port = Number(match[1]);
  assert.ok(port >= 1024 && port <= 65535 && ![5432, 56432, 56433].includes(port));
  return port;
}

export function rehearsalMode(args: string[]) {
  if (!args.length) return 'full';
  if (args.length === 1 && args[0] === '--backup-only') return 'backup';
  throw new Error('Only --backup-only is supported');
}

export async function withCluster(work: (cluster: Cluster, mode: ReturnType<typeof rehearsalMode>) => Promise<void>) {
  const mode = rehearsalMode(process.argv.slice(2));
  assert.ok(!process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT, 'Use the default local Docker context');
  const host = localSocket(docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']).toString().trim());
  const command = (args: string[], password?: string, input?: Buffer) => docker(['--host', host, ...args], password, input);
  const name = 'foghorn-rehearsal-' + randomBytes(12).toString('hex');
  const password = secret();
  const id = command(['run', '--rm', '--detach', '--pull=never', '--name', name, '--tmpfs', '/var/lib/postgresql',
    '--publish', '127.0.0.1::5432', '--env', 'POSTGRES_PASSWORD', image, '-c', 'cluster_name=' + name], password)
    .toString().trim();
  assert.match(id, /^[0-9a-f]{64}$/);
  try {
    const port = publishedPort(command(['port', id, '5432/tcp']).toString().trim());
    const admin = new Client({host: '127.0.0.1', port, database: 'postgres', user: 'postgres',
      password, connectionTimeoutMillis: 5000, ssl: false});
    for (let attempt = 0; ; attempt++) {
      try {
        command(['exec', id, 'pg_isready', '-q', '-U', 'postgres', '-h', '127.0.0.1']);
        break;
      } catch {
        if (attempt >= 59) throw new Error('Isolated server unavailable');
        await delay(500);
      }
    }
    await admin.connect();
    const passwords = {store_migrator: secret(), store_runtime: secret()};
    try {
      const {rows: [identity]} = await admin.query("SELECT current_setting('cluster_name') AS name, current_database() AS db");
      assert.deepEqual(identity, {name, db: 'postgres'});
      await admin.query(`CREATE ROLE store_migrator LOGIN PASSWORD '${passwords.store_migrator}';
        CREATE ROLE store_runtime LOGIN CONNECTION LIMIT ${runtimeConnections} PASSWORD '${passwords.store_runtime}';
        ALTER ROLE store_runtime SET lock_timeout = '2s';
        ALTER ROLE store_runtime SET statement_timeout = '4s';
        ALTER ROLE store_runtime SET idle_in_transaction_session_timeout = '10s'`);
      for (const db of ['fresh', 'upgrade', 'recovered']) {
        await admin.query('CREATE DATABASE ' + db + ' OWNER store_migrator TEMPLATE template0');
        await admin.query('REVOKE ALL ON DATABASE ' + db + ' FROM PUBLIC');
        await admin.query('GRANT CONNECT ON DATABASE ' + db + ' TO store_runtime');
      }
    } finally {await admin.end();}
    const exec = ['exec', '-i', '--user', 'postgres', id];
    await work({
      url: (db, role) => `postgresql://${role}:${passwords[role]}@127.0.0.1:${port}/${db}`,
      backup() {
        const archive = command([...exec, 'pg_dump', '-U', 'store_migrator', '-Fc', '--no-acl', 'fresh']);
        assert.equal(archive.subarray(0, 5).toString(), 'PGDMP');
        command([...exec, 'pg_restore', '--list'], undefined, archive);
        return archive;
      },
      restore(archive) {
        command([...exec, 'pg_restore', '-U', 'store_migrator', '--exit-on-error', '--single-transaction',
          '--no-owner', '--no-acl', '--dbname=recovered'], undefined, archive);
      }
    }, mode);
  } finally {
    // Never address an existing container by service name. Only remove the exact ID returned above.
    command(['rm', '--force', id]);
  }
}

export type Cluster = {
  url: (db: Database, role: Role) => string;
  backup: () => Buffer;
  restore: (archive: Buffer) => void;
};
