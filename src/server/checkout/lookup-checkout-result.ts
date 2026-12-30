import 'server-only';
import type {Prisma} from '@/generated/prisma/client';

type CheckoutResult =
  | {kind: 'missing'}
  | {kind: 'replay'; orderId: string}
  | {kind: 'conflict'; code: 'IDEMPOTENCY_CONFLICT'};

// The checkout caller resolves the session user and checks this result before quote expiry.
export async function lookupCheckoutResult(
  db: Pick<Prisma.TransactionClient, 'order'>,
  userId: string,
  idempotencyKey: string,
  payloadHash: string
): Promise<CheckoutResult> {
  const order = await db.order.findFirst({
    where: {customer: {userId}, operation: 'PLACE_ORDER', idempotencyKey},
    select: {id: true, payloadHash: true}
  });
  if (!order) return {kind: 'missing'};
  if (order.payloadHash !== payloadHash) return {kind: 'conflict', code: 'IDEMPOTENCY_CONFLICT'};
  return {kind: 'replay', orderId: order.id};
}
