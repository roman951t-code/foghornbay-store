import {PrismaPg} from '@prisma/adapter-pg';
import {PrismaClient} from '../src/generated/prisma/client';
import {prismaPoolConfig} from '../src/server/db/pool-config';
import {parseUsdToUah} from '../src/lib/pricing/money';
import {readExchangeRate, setManualRate} from '../src/server/pricing/exchange-rates';
import {assertLocalDatabase} from './lib/database-target.mjs';
import {loadProjectEnv} from './lib/load-env.mjs';
import {performanceDatabaseUrl} from './lib/performance-database';

async function main() {
  const [action, ...args] = process.argv.slice(2);
  const write = action === 'set';
  const target = args[write ? 1 : 0] ?? 'dev';
  if ((!write && action !== 'show') || args.length > (write ? 2 : 1) || (write && !args[0])
    || (target !== 'dev' && target !== 'test' && target !== 'performance')) {
    throw new Error('Usage: fx:show [dev|test|performance] or fx:set <USD-to-UAH rate> [dev|test|performance].');
  }
  if (write) parseUsdToUah(args[0]);
  loadProjectEnv();
  const connectionString = target === 'performance' ? performanceDatabaseUrl(process.env.TEST_DATABASE_URL)
    : assertLocalDatabase(target === 'dev' ? process.env.DATABASE_URL : process.env.TEST_DATABASE_URL, target);
  const db = new PrismaClient({adapter: new PrismaPg(prismaPoolConfig(connectionString, {options: '-c search_path=public'}))});
  try {
    const rate = write ? await setManualRate(db, args[0]) : await readExchangeRate(db);
    console.log(rate ? target + ' USD/UAH: ' + rate.usdToUah + ' (v' + rate.version + ', ' + rate.recordedAt + ')'
      : target + ': no manual USD-to-UAH rate is configured.');
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  if (error instanceof RangeError || (error instanceof Error && /^(Refused database operation|Usage:)/.test(error.message))) {
    console.error(error.message);
  } else {
    console.error('FX operation failed. Check local database readiness and migrations.');
  }
  process.exitCode = 1;
});
