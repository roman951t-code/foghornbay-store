import {z} from 'zod';
import {routing} from '@/i18n/routing';
import {cartVersion} from './cart';
import {deliveryCarriers} from './delivery';

const text = z.string().trim().min(1).max(200);
export const shippingAddress = z.strictObject({
  countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/),
  city: text, addressLine1: text, addressLine2: text.optional(),
  region: text.optional(), postalCode: z.string().trim().min(1).max(32).optional()
});
const locale = z.enum(routing.locales);
export const quoteReference = z.strictObject({id: z.uuid(), revision: cartVersion});
const changes = z.strictObject({
  address: shippingAddress.nullable().optional(),
  carrier: z.enum(deliveryCarriers).optional(),
  couponCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{0,63}$/).nullable().optional()
}).refine(fields => fields.address !== undefined || fields.carrier !== undefined || fields.couponCode !== undefined);

export const checkoutQuoteRequest = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('review'), locale}),
  z.strictObject({kind: z.literal('edit'), locale, seen: quoteReference, changes}),
  z.strictObject({kind: z.literal('confirm'), locale, seen: quoteReference, terms: z.literal(true), privacy: z.literal(true)})
]);
export type CheckoutQuoteRequest = z.infer<typeof checkoutQuoteRequest>;
