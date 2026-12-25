import type {Pool, PoolClient} from 'pg';
import {runtimeConnections} from './cluster';

// Use real permission checks even on an empty store. WHERE false avoids touching
// any commerce rows if a role was accidentally granted too much access.
const forbidden = {
  migrationRole: 'SET LOCAL ROLE store_migrator',
  schemaCreation: 'CREATE SCHEMA restricted_operation',
  tableCreation: 'CREATE TABLE public.restricted_operation (id int)',
  migrationHistory: 'SELECT 1 FROM public._prisma_migrations LIMIT 0',
  settings: 'SELECT 1 FROM public."StoreSetting" LIMIT 0',
  publishing: 'UPDATE public."Product" SET status = status WHERE false',
  reviewModeration: 'UPDATE public."Review" SET status = status WHERE false',
  reviewReassignment: 'UPDATE public."Review" SET "customerId" = "customerId" WHERE false',
  pricing: 'UPDATE public."ProductVariant" SET "priceUsdCents" = 1 WHERE false',
  exchangeRate: 'INSERT INTO public."ExchangeRate" ("usdToUah") SELECT 1 WHERE false',
  couponTerms: 'UPDATE public."Coupon" SET enabled = false WHERE false',
  receiptAmount: 'UPDATE public."Order" SET "totalMinor" = 0 WHERE false',
  receiptDeletion: 'DELETE FROM public."Order" WHERE false',
  receiptHistory: 'DELETE FROM public."OrderEvent" WHERE false'
};

async function expectDenied(client: PoolClient, label: string, query: string) {
  await client.query('SAVEPOINT privilege_check');
  let failure = 'Runtime role unexpectedly allowed ';
  try {
    await client.query(query);
  } catch (error) {
    // A syntax error, missing migration or timeout must never count as a denial.
    if (error instanceof Error && 'code' in error && error.code === '42501') return;
    failure = 'Runtime privilege probe failed unexpectedly for ';
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT privilege_check');
    await client.query('RELEASE SAVEPOINT privilege_check');
  }
  throw new Error(failure + label);
}

export async function verifyRuntime(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const {rows} = await client.query<{restricted: boolean; bounded: boolean}>(`
      SELECT current_user = 'store_runtime' AND session_user = current_user
          AND rolconnlimit = $1 AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
          AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
          AND NOT has_database_privilege(current_database(), 'CREATE,TEMPORARY')
          AND NOT has_schema_privilege('public', 'CREATE') AS restricted,
        current_setting('lock_timeout')::interval = interval '2 seconds'
          AND current_setting('statement_timeout')::interval = interval '4 seconds'
          AND current_setting('idle_in_transaction_session_timeout')::interval = interval '10 seconds' AS bounded
      FROM pg_roles r WHERE rolname = current_user`, [runtimeConnections]);
    if (!rows[0]?.restricted) throw new Error('Expected an isolated store_runtime login.');
    if (!rows[0].bounded) throw new Error('Runtime login timeout settings do not match the rehearsal.');
    await client.query('SELECT "usdToUah" FROM public."ExchangeRate" LIMIT 0');
    await client.query('SELECT code FROM public."Coupon" WHERE false FOR UPDATE');
    await client.query('UPDATE public."ProductVariant" SET stock = stock WHERE false');
    await client.query('UPDATE public."Order" SET status = status WHERE false');
    for (const [label, query] of Object.entries(forbidden)) await expectDenied(client, label, query);
  } finally {
    try {
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  }
}
