import {Client} from 'pg';
import {assertLocalDatabase} from './database-target.mjs';

export const performanceDatabase = 'store_fullstack_perf';
type Identity = {name: string; role: string};

export function assertPerformanceIdentity(identity: Identity) {
  if (identity.name !== performanceDatabase || identity.role !== 'store_test') {
    throw new Error('Refused performance seed: the connected database or role does not match the performance target.');
  }
}

export function performanceDatabaseUrl(rawTestUrl: string | undefined) {
  const target = new URL(assertLocalDatabase(rawTestUrl, 'test'));
  target.pathname = '/' + performanceDatabase;
  target.searchParams.set('schema', 'public');
  return target.href;
}

export async function preparePerformanceDatabase(rawTestUrl: string | undefined) {
  const target = performanceDatabaseUrl(rawTestUrl);
  const testUrl = assertLocalDatabase(rawTestUrl, 'test');
  const admin = new Client({connectionString: testUrl});
  await admin.connect();
  try {
    const {rows: [identity]} = await admin.query<Identity>('SELECT current_database() AS name, current_user AS role');
    if (identity.name !== 'store_fullstack_test' || identity.role !== 'store_test') {
      throw new Error('Refused performance setup: expected the local test database and role.');
    }
    // Creating a database requires a session lock outside a transaction. Disconnecting releases it.
    await admin.query('SELECT pg_advisory_lock(13014, 0)');
    const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [performanceDatabase]);
    if (!existing.rowCount) await admin.query('CREATE DATABASE store_fullstack_perf');
  } finally {
    await admin.end();
  }
  const connection = new Client({connectionString: target});
  await connection.connect();
  try {
    const {rows: [identity]} = await connection.query<Identity>('SELECT current_database() AS name, current_user AS role');
    assertPerformanceIdentity(identity);
  } finally {
    await connection.end();
  }
  return target;
}
