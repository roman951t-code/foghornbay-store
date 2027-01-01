import {checkServerIdentity, TLSSocket} from 'node:tls';
import {PrismaPg} from '@prisma/adapter-pg';
import {Client} from 'pg';
import {PrismaClient, type Prisma} from '../../src/generated/prisma/client';
import {prismaPoolConfig} from '../../src/server/db/pool-config';
import {migrationManifest} from '../../scripts/lib/catalog-migrations';

export type CatalogTarget = 'preview' | 'production' | 'fixture';
type Identity = {name: string; role: string; schema: string; tls: boolean; cluster?: string};

export function checkCatalogIdentity(identity: Identity, target: CatalogTarget) {
  const {name, role, schema, tls} = identity;
  if (target === 'fixture') {
    if (role === 'store_test' && ((name === 'store_fullstack_test' && /^fixture_[a-f0-9]{32}$/.test(schema)) ||
        (/^store_e2e_[a-f0-9]{32}$/.test(name) && schema === 'public'))) return;
    if (role === 'store_migrator' && name === 'fresh' && schema === 'public' && !tls &&
        /^foghorn-rehearsal-[a-f0-9]{24}$/.test(identity.cluster ?? '')) return;
  } else if ((target === 'preview' || target === 'production') && name === 'store_' + target &&
      role === 'store_migrator' && schema === 'public' && tls) return;
  throw new Error('Unexpected catalog provisioning identity');
}

export function operatorUrl(raw: string | undefined, target: 'preview' | 'production') {
  const url = raw && URL.parse(raw);
  if (!url || !['preview', 'production'].includes(target) || url.protocol !== 'postgresql:' ||
      url.username !== 'store_migrator' || !url.password || url.pathname !== '/store_' + target ||
      !/^ep-[a-z0-9-]+(?:\.c-[0-9]+)?\.us-east-2\.aws\.neon\.tech$/.test(url.hostname) ||
      url.hostname.split('.')[0].endsWith('-pooler') || (url.port && url.port !== '5432') ||
      url.search !== '?sslmode=verify-full' || url.hash) throw new Error('Invalid catalog operator configuration');
  return url.href;
}

// Neon terminates client TLS at its proxy. pg_stat_ssl only sees the backend hop.
// Refuse every new connection before the pool can lend it to a transaction.
export function verifyOperatorSocket(stream: unknown, host: string) {
  if (!(stream instanceof TLSSocket) || !stream.encrypted || stream.authorized !== true ||
      checkServerIdentity(host, stream.getPeerCertificate())) throw new Error('Invalid catalog operator TLS');
}

const operators = new WeakMap<PrismaClient, 'preview' | 'production'>();

export function createCatalogOperator(raw: string | undefined, target: 'preview' | 'production') {
  const url = operatorUrl(raw, target);
  const {hostname} = new URL(url);
  const config = prismaPoolConfig(url, {max: 1, connectionTimeoutMillis: 8000});
  config.onConnect = client => {
    if (!(client instanceof Client)) throw new Error('Invalid catalog operator client');
    verifyOperatorSocket(client.connection.stream, hostname);
    operators.set(db, target);
  };
  const db = new PrismaClient({adapter: new PrismaPg(config)});
  return db;
}

export async function guardCatalog(db: PrismaClient, tx: Prisma.TransactionClient, target: CatalogTarget) {
  const [identity] = await tx.$queryRaw<Identity[]>`SELECT current_database() AS name, current_user AS role,
    current_schema() AS schema, current_setting('cluster_name', true) AS cluster,
    coalesce((SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()), false) AS tls`;
  const tls = target === 'fixture' ? identity.tls : operators.get(db) === target;
  checkCatalogIdentity({...identity, tls}, target);
  const [lock] = await tx.$queryRaw<{acquired: boolean}[]>`SELECT pg_try_advisory_xact_lock(68068, 1) AS acquired`;
  if (!lock.acquired) throw new Error('Another release operation holds the database lock');
  const rate = await tx.exchangeRate.findFirst({orderBy: {version: 'desc'}, select: {usdToUah: true}});
  if (!rate?.usdToUah.gt(0)) throw new Error('Missing manual exchange rate');
  // Test schemas and browser databases apply SQL directly. The disposable recovery drill uses the real CLI ledger.
  if (identity.role === 'store_migrator') {
    const expected = await migrationManifest();
    const actual = await tx.$queryRaw<{name: string; checksum: string; applied: boolean}[]>`
      SELECT migration_name AS name, checksum, finished_at IS NOT NULL AND rolled_back_at IS NULL AS applied
      FROM public._prisma_migrations ORDER BY migration_name`;
    if (actual.length !== expected.length || actual.some((row, i) => !row.applied ||
        row.name !== expected[i].name || row.checksum !== expected[i].checksum)) throw new Error('Unexpected migration ledger');
  }
}
