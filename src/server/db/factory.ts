import 'server-only';
import {PrismaPg} from '@prisma/adapter-pg';
import {PrismaClient} from '@/generated/prisma/client';
import {prismaPoolConfig, storefrontPoolLimits} from './pool-config';

export function createDatabaseClient(connectionString: string) {
  const adapter = new PrismaPg(prismaPoolConfig(connectionString, storefrontPoolLimits));
  return new PrismaClient({adapter, log: []});
}
