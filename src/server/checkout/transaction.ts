import 'server-only';
import {Prisma, type PrismaClient} from '@/generated/prisma/client';

function retryable(error: unknown) {
  if (!(error instanceof Error)) return false;
  let cause: unknown;
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2002' || error.code === 'P2034') return true;
    if (error.code !== 'P2010') return false;
    if (error.meta?.code === '40001' || error.meta?.code === '40P01') return true;
    const adapter = error.meta?.driverAdapterError as {cause?: unknown} | undefined;
    cause = adapter?.cause;
  } else if (error.name === 'DriverAdapterError') {
    // PostgreSQL can detect a serialization conflict at COMMIT, outside the Prisma query wrapper.
    cause = error.cause;
  }
  return !!cause && typeof cause === 'object' && 'originalCode' in cause
    && (cause.originalCode === '40001' || cause.originalCode === '40P01');
}

export async function checkoutTransaction<T>(
  db: Pick<PrismaClient, '$transaction'>, work: (tx: Prisma.TransactionClient) => Promise<T>
) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.$transaction(work, {isolationLevel: 'Serializable'});
    } catch (error) {
      if (attempt >= 3 || !retryable(error)) throw error;
    }
  }
}
