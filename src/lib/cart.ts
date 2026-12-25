import {z} from 'zod';
import {routing} from '@/i18n/routing';

export const maxCartQuantity = 99;
export const cartBatchSize = 50;
const variantId = z.uuid().toLowerCase();
const quantity = z.int().min(1).max(maxCartQuantity);
export const cartVersion = z.string().regex(/^(0|[1-9]\d{0,18})$/);
export const cartEdit = z.strictObject({
  variantId, quantity: z.union([z.literal('add'), z.int().min(0).max(maxCartQuantity)]), version: cartVersion
});
export const cartTransfer = z.strictObject({
  id: z.uuid().toLowerCase(), locale: z.enum(routing.locales),
  lines: z.array(z.strictObject({variantId, quantity})).min(1).max(cartBatchSize)
    .refine(lines => new Set(lines.map(line => line.variantId)).size === lines.length, 'Duplicate SKU')
});

export type CartLine = {variantId: string; quantity: number};
export type CartSnapshot = {version: string; lines: CartLine[]};
export type CartEdit = z.infer<typeof cartEdit>;
export type CartTransfer = z.infer<typeof cartTransfer>;
export type CartFeedback = 'added' | 'already' | 'updated' | 'removed' | 'cartChanged' | 'outOfStock'
  | 'unavailable' | 'failed' | 'sessionChanged';
export type TransferResult = {status: 'merged'; applied: CartLine[]} | {status: 'cartChanged' | 'idempotencyConflict'};

// Card adds ensure membership. An explicit quantity replaces the entire line.
export function editedQuantity(current: number, requested: CartEdit['quantity']) {
  return requested === 'add' ? Math.max(1, current) : requested;
}

export function editFeedback(current: number, next: number) {
  if (next === 0) return 'removed';
  if (current === 0) return 'added';
  return current === next ? 'already' : 'updated';
}
