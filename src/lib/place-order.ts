import {z} from 'zod';
import {cartVersion} from './cart';

export const idempotencyKey = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
export const contactEmail = z.string().trim().max(254).pipe(z.email());
export const contactPhone = z.string().trim().regex(/^\+[1-9]\d{6,14}$/);
export const orderRequest = z.strictObject({
  quoteId: z.uuid().toLowerCase(),
  quoteRevision: cartVersion,
  recipientName: z.string().trim().min(1).max(200),
  contactEmail: contactEmail.optional(),
  contactPhone: contactPhone.optional()
}).refine(input => input.contactEmail || input.contactPhone, 'Provide an email or phone number.');
export type OrderRequest = z.infer<typeof orderRequest>;
