import type {Prisma} from '../../src/generated/prisma/client';

// Read only expiry timestamps. A full batch is a lower bound, never a deletion manifest.
export async function reviewExpiredAuth(db: Pick<Prisma.TransactionClient, 'session' | 'verification'>, now: Date) {
  const cutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const query = {
    where: {expiresAt: {lte: cutoff}}, select: {expiresAt: true},
    orderBy: {expiresAt: 'asc' as const}, take: 100
  };
  const sessions = await db.session.findMany(query);
  const verifications = await db.verification.findMany(query);
  return {sessions: sessions.length, verifications: verifications.length};
}
