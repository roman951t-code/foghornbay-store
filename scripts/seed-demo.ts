import {PrismaPg} from '@prisma/adapter-pg';
import {PrismaClient} from '../src/generated/prisma/client';
import {prismaPoolConfig} from '../src/server/db/pool-config';
import {seedDemoCatalog} from '../prisma/seed/demo';
import {refreshDemoPolicies} from '../prisma/seed/information-pages';
import {assertLocalDatabase} from './lib/database-target.mjs';
import {loadProjectEnv} from './lib/load-env.mjs';

async function main() {
  const [target = 'dev', ...extra] = process.argv.slice(2);
  const policiesOnly = extra.length === 1 && extra[0] === '--policies-only';
  const adoptStock = extra.length === 1 && extra[0] === '--adopt-example-stock';
  if ((target !== 'dev' && target !== 'test') || (extra.length && !policiesOnly && !adoptStock)) {
    throw new Error('Expected one demo seed target: dev or test, optionally followed by --policies-only or --adopt-example-stock.');
  }
  loadProjectEnv();
  const url = target === 'dev' ? process.env.DATABASE_URL : process.env.TEST_DATABASE_URL;
  const connectionString = assertLocalDatabase(url, target);
  const db = new PrismaClient({adapter: new PrismaPg(prismaPoolConfig(connectionString))});
  try {
    if (policiesOnly) {
      const updated = await db.$transaction(refreshDemoPolicies);
      console.log('Updated unchanged demo policy translations on ' + target + ':', updated);
      return;
    }
    const result = await seedDemoCatalog(db, adoptStock);
    console.log('Verified demo catalog on ' + target + ':', result);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  // Database diagnostics can contain connection details or row values.
  if (error instanceof Error && error.name.startsWith('Prisma')) {
    console.error('Demo seed failed. Check local database readiness, migrations and catalog key conflicts.', 'code' in error ? error.code : '');
  } else if (error instanceof Error) {
    console.error(error.message);
  }
  process.exitCode = 1;
});
