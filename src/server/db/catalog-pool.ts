import 'server-only';
import {AsyncLocalStorage} from 'node:async_hooks';
import {Pool, type PoolClient} from 'pg';
import {storeSignal} from '@/server/diagnostics/store-signal';

type Attempt = {retried: boolean; unavailable: boolean};
const bootstrap = new AsyncLocalStorage<Attempt>();
type Connected = Parameters<Pool['connect']>[0];

export class CatalogConnectionError extends Error {}

// Scope the extra connection attempt to the request's catalog preparation, not
// checkout, session checks, health probes or later reads in a transaction.
export async function prepareCatalog<T>(work: () => Promise<T>) {
  const attempt = {retried: false, unavailable: false};
  try {
    const result = await bootstrap.run(attempt, work);
    if (attempt.retried) storeSignal('CATALOG_CONNECTION_RECOVERED');
    return result;
  } catch (cause) {
    if (!attempt.unavailable) throw cause;
    storeSignal('CATALOG_CONNECTION_UNAVAILABLE');
    throw new CatalogConnectionError('Catalog connection unavailable', {cause});
  }
}

function transient(error: NodeJS.ErrnoException) {
  // pg-pool distinguishes a failed new connection from waiting for a full pool.
  return error.message === 'Connection terminated due to connection timeout' ||
    ['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN'].includes(error.code ?? '');
}

export class StorePool extends Pool {
  override connect(): Promise<PoolClient>;
  override connect(callback: Connected): void;
  override connect(callback?: Connected) {
    // Pool.query acquires a client through the callback API before sending SQL.
    // Never resubmit a statement, including SELECT store_apply_due(), which can write.
    if (!callback) return super.connect();
    const attempt = bootstrap.getStore();
    if (!attempt) return super.connect(callback);

    const acquired: Connected = (error, client, release) => {
      if (error && transient(error) && !attempt.retried) {
        attempt.retried = true;
        return super.connect(acquired);
      }
      if (error) attempt.unavailable = true;
      callback(error, client, release);
    };
    super.connect(acquired);
  }
}
