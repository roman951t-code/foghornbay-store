import type {ExchangeRate, Prisma, PrismaClient} from '@/generated/prisma/client';
import {parseUsdToUah} from '@/lib/pricing/money';

function snapshot(row: ExchangeRate) {
  return {version: row.version, usdToUah: row.usdToUah.toFixed(8), recordedAt: row.recordedAt.toISOString()};
}

export async function readExchangeRate(db: Pick<Prisma.TransactionClient, 'exchangeRate'>, version?: number) {
  if (version !== undefined && (!Number.isInteger(version) || version < 1 || version > 2_147_483_647)) {
    throw new RangeError('Invalid FX version.');
  }
  const row = version === undefined
    ? await db.exchangeRate.findFirst({orderBy: {version: 'desc'}})
    : await db.exchangeRate.findUnique({where: {version}});
  return row && snapshot(row);
}

export async function setManualRate(db: PrismaClient, input: string) {
  const {decimal} = parseUsdToUah(input);
  return db.$transaction(async tx => {
    // Read the latest committed version after any competing setter releases the lock.
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(15015, hashtext(current_schema()::text))`;
    const current = await readExchangeRate(tx);
    if (current?.usdToUah === decimal) return current;
    const [row] = await tx.$queryRaw<ExchangeRate[]>`
      INSERT INTO "ExchangeRate" ("usdToUah", "recordedAt") VALUES (${decimal}::numeric, clock_timestamp())
      RETURNING "version", "usdToUah", "recordedAt"
    `;
    return snapshot(row);
  }, {isolationLevel: 'ReadCommitted'});
}
