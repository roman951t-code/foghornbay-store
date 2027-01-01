import {PrismaPg} from '@prisma/adapter-pg';
import {PrismaClient} from '../src/generated/prisma/client';
import {prismaPoolConfig} from '../src/server/db/pool-config';
import {seedPerformanceCatalog} from '../prisma/seed/performance';
import {loadProjectEnv} from './lib/load-env.mjs';
import {performanceDatabase, preparePerformanceDatabase} from './lib/performance-database';
import {runNode} from './lib/run-command.mjs';

async function main() {
  if (process.argv.length !== 2) throw new Error('Usage: npm run db:seed:performance (no arguments).');
  loadProjectEnv();
  const connectionString = await preparePerformanceDatabase(process.env.TEST_DATABASE_URL);
  const migration = runNode('node_modules/prisma/build/index.js', ['migrate', 'deploy'], {
    PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, CI: process.env.CI,
    NODE_ENV: 'test', DATABASE_URL: connectionString
  });
  if (migration) throw new Error('Performance database migration failed.');
  const db = new PrismaClient({adapter: new PrismaPg(prismaPoolConfig(connectionString, {options: '-c search_path=public'}))});
  try {
    const result = await seedPerformanceCatalog(db);
    console.log('Verified catalog in ' + performanceDatabase + ':', result);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  if (error instanceof Error && /^(Usage:|Refused |Performance database migration failed)/.test(error.message)) {
    console.error(error.message);
  } else {
    console.error('Performance seed failed. Check the local test service, migrations and fixture key conflicts.');
  }
  process.exitCode = 1;
});
