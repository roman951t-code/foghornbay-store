import 'server-only';
import {getServerEnv, isHostedBuild} from '@/env/server';
import {createDatabaseClient} from './factory';

const globalDatabase = globalThis as unknown as {storeDatabase?: ReturnType<typeof createDatabaseClient>};

export function getDatabase() {
  if (isHostedBuild()) throw new Error('Database access disabled during hosted build');
  return globalDatabase.storeDatabase ??= createDatabaseClient(getServerEnv().DATABASE_URL);
}
