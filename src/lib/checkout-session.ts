import {z} from 'zod';
import {idempotencyKey, orderRequest} from './place-order';
import {quoteReference} from './checkout-quote';
import {deliveryCarriers} from './delivery';
const key = 'foghorn-checkout-v1';
const field = z.string().max(254);
const formFields = z.object({
  carrier: z.enum(deliveryCarriers).optional(),
  given: field, family: field, middle: field, email: field, phone: field, countryCode: field, region: field,
  city: field, postalCode: field, addressLine1: field, addressLine2: field, terms: z.boolean(), privacy: z.boolean()
});
export type Fields = z.infer<typeof formFields>;
const pending = z.object({key: idempotencyKey, body: orderRequest});
export type Pending = z.infer<typeof pending>;
const saved = z.object({owner: z.string(), fields: formFields, pending: pending.nullable(), detailsSaved: z.boolean().default(false),
  acceptedFor: quoteReference.optional()});
export function readCheckout(owner: string) {
  try {
    const raw = sessionStorage.getItem(key);
    const record = raw && saved.safeParse(JSON.parse(raw));
    if (record && record.success && record.data.owner === owner) return record.data;
  } catch { /* Storage is optional while entering details. */ }
  return null;
}
export function storeCheckout(owner: string, fields: Fields, attempt: Pending | null, detailsSaved: boolean,
  acceptedFor?: z.infer<typeof quoteReference>) {
  try { sessionStorage.setItem(key, JSON.stringify({owner, fields, pending: attempt, detailsSaved, acceptedFor})); return true; }
  catch { return false; }
}
export function clearCheckout() {
  try { sessionStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
}
export function discardOtherCheckout(owner: string | null) {
  if (!owner || !readCheckout(owner)) clearCheckout();
}
