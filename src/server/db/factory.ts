import 'server-only';
import {PrismaPg} from '@prisma/adapter-pg';
import {PrismaClient} from '@/generated/prisma/client';
import {prismaPoolConfig, storefrontPoolLimits} from './pool-config';

export function createDatabaseClient(connectionString: string) {
  const pool = prismaPoolConfig(connectionString, storefrontPoolLimits);
  // React's development traces can follow a reused socket back to the catalog
  // layout, making Webpack reload product pages for a missing catalog module.
  if (process.env.NODE_ENV === 'development' && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(connectionString).hostname)) {
    pool.maxUses = 1;
  }
  const adapter = new PrismaPg(pool);
  return new PrismaClient({adapter, log: []});
}
