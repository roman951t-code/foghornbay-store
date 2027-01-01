import {z} from 'zod';
import {shippingAddress} from './checkout-quote';
import {countries} from './countries';
import {contactEmail, contactPhone} from './place-order';

export type AddressFields = Record<keyof z.infer<typeof shippingAddress>, string>;
export const blankAddress: AddressFields = {countryCode: 'UA', region: '', city: '', postalCode: '', addressLine1: '', addressLine2: ''};
export type SavedAddress = {id: string; fields: AddressFields; revision: string; hasOthers: boolean};
export type Names = {given: string; family: string; middle: string};
export type Contacts = {email: string; phone: string};
export type Profile = {
  owner: string; names: Names; revision: string; address: SavedAddress | null;
  email: string; emailVerified: boolean; phone: string; phoneVerified: boolean;
  contacts: Contacts; contactRevision: Contacts; notificationMethod: keyof Contacts | null;
};
export type CheckoutProfile = Pick<Profile, 'owner' | 'names' | 'revision' | 'address' | 'contacts'>;
export type ProfileResult<T = Profile> = {status: 'saved'; profile: T} | {status: 'invalid' | 'changed' | 'sessionChanged' | 'failed'};

const name = z.string().trim().min(1).max(200);
const names = z.strictObject({given: name, family: name, middle: z.string().trim().max(200)})
  .refine(v => [v.given,v.middle,v.family].filter(Boolean).join(' ').length <= 200);
const optional = z.string().trim().max(200);
const address = shippingAddress.extend({countryCode: shippingAddress.shape.countryCode.refine(v => countries.includes(v)),
  region: optional, postalCode: z.string().trim().max(32), addressLine2: optional});
const revision = z.string().regex(/^[0-9a-f]{64}$/);
const replaceOthers = z.boolean().optional();
export const recipientContacts = z.strictObject({email: contactEmail.or(z.literal('')), phone: contactPhone.or(z.literal(''))})
  .refine(v => !!(v.email || v.phone));
export const checkoutDetails = z.strictObject({names, fields: address, contacts: recipientContacts});
export const profileEdit = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('names'), revision, names}),
  z.strictObject({kind: z.literal('checkout'), revision, details: checkoutDetails, replaceOthers}),
  z.strictObject({kind: z.literal('notification'), method: z.enum(['email', 'phone'])}),
  z.strictObject({kind: z.literal('create'), id: z.uuid(), fields: address}),
  z.strictObject({kind: z.literal('update'), id: z.uuid(), revision, fields: address, replaceOthers}),
  z.strictObject({kind: z.literal('delete'), id: z.uuid(), revision, replaceOthers})
]);
export type ProfileEdit = z.input<typeof profileEdit>;

export function addressMatches(address: SavedAddress | null, fields: z.infer<typeof shippingAddress>) {
  return !!address && Object.entries(address.fields).every(([key, value]) =>
    value === (fields[key as keyof AddressFields] ?? ''));
}

export function preferredMethod(contacts: Contacts, saved: keyof Contacts | null) {
  if (saved && contacts[saved]) return saved;
  return contacts.email ? 'email' : contacts.phone ? 'phone' : null;
}

export function addressSummary(fields: AddressFields, countries: Record<string, string>) {
  const country = countries[fields.countryCode] ?? fields.countryCode;
  return [fields.addressLine1, fields.addressLine2, fields.city, fields.region, fields.postalCode, country].filter(Boolean).join(', ');
}
