import 'server-only';
import {internalEmail} from '@/server/auth/contact';
import {createHash} from 'node:crypto';
import type {Prisma, PrismaClient, CustomerAddress} from '@/generated/prisma/client';
import {addressMatches, preferredMethod, profileEdit, type AddressFields, type CheckoutProfile, type Contacts, type Profile, type ProfileResult} from '@/lib/profile';

type Reader = Pick<Prisma.TransactionClient, 'user'>;

// Order contacts can differ from the login. Keep account-only fields in the cabinet.
export function forCheckout({owner, names, revision, address, contacts, contactRevision}: Profile): CheckoutProfile {
  // Checkout updates all three sections. The cabinet saves each one independently.
  return {owner, names, revision: digest([revision, contactRevision.email, contactRevision.phone, address?.revision ?? '']), address, contacts};
}

function addressView({id, countryCode, region, city, postalCode, addressLine1, addressLine2}: CustomerAddress, hasOthers: boolean) {
  const fields = {countryCode, region: region ?? '', city, postalCode: postalCode ?? '', addressLine1, addressLine2: addressLine2 ?? ''};
  return {id, fields, hasOthers, revision: digest([id, ...Object.values(fields), String(hasOthers)])};
}

const digest = (values: string[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');

export async function readProfile(db: Reader, owner: string): Promise<Profile | null> {
  const user = await db.user.findUnique({where: {id: owner}, select: {email: true, emailVerified: true, phoneNumber: true, phoneNumberVerified: true,
    customer: {select: {firstName: true, lastName: true, middleName: true, orderEmail: true, orderPhone: true, notificationMethod: true,
      // Preserve the first address in the previous cabinet order. One extra row triggers the legacy warning.
      addresses: {orderBy: [{city: 'asc'}, {addressLine1: 'asc'}, {id: 'asc'}], take: 2}
    }}}});
  if (!user) return null;
  const {customer} = user;
  const names = {given: customer?.firstName ?? '', family: customer?.lastName ?? '', middle: customer?.middleName ?? ''};
  const address = customer?.addresses[0] ? addressView(customer.addresses[0], customer.addresses.length > 1) : null;
  const email = internalEmail(user.email) ? '' : user.email;
  const phone = user.phoneNumber ?? '';
  const contacts = customer?.orderEmail || customer?.orderPhone
    ? {email: customer.orderEmail ?? '', phone: customer.orderPhone ?? ''} : {email, phone};
  return {owner, names, revision: digest(Object.values(names)), address,
    contactRevision: {email: digest([email, contacts.email]), phone: digest([phone, contacts.phone])},
    email, emailVerified: user.emailVerified, phone, phoneVerified: user.phoneNumberVerified === true,
    contacts, notificationMethod: preferredMethod(contacts, customer?.notificationMethod ?? null)};
}

export function orderContacts(contacts: Contacts, method: Profile['notificationMethod']) {
  return {orderEmail: contacts.email || null, orderPhone: contacts.phone || null,
    notificationMethod: preferredMethod(contacts, method)};
}

function addressData({region, postalCode, addressLine2, ...fields}: AddressFields) {
  return {...fields, region: region || null, postalCode: postalCode || null, addressLine2: addressLine2 || null};
}

async function saveAddress(tx: Prisma.TransactionClient, customerId: string, current: Profile['address'], fields: AddressFields) {
  const data = addressData(fields);
  if (!current) {
    await tx.customerAddress.create({data: {customerId, ...data}});
    return;
  }
  if (!addressMatches(current, fields)) {
    await tx.customerAddress.update({where: {id: current.id, customerId}, data});
  }
  if (current.hasOthers) {
    await tx.customerAddress.deleteMany({where: {customerId, id: {not: current.id}}});
  }
}

export async function editProfile(db: Pick<PrismaClient, '$transaction'>, owner: string, input: unknown): Promise<ProfileResult> {
  const parsed = profileEdit.safeParse(input);
  if (!parsed.success) return {status: 'invalid'};
  const edit = parsed.data;
  return db.$transaction(async tx => {
    // Serialize account edits. Each form compares only the record the customer originally saw.
    const locked = await tx.$queryRaw<{id: string}[]>`SELECT id FROM "User" WHERE id = ${owner} FOR UPDATE`;
    if (!locked.length) return {status: 'sessionChanged'};
    const before = await readProfile(tx, owner);
    if (!before) return {status: 'sessionChanged'};
    const customer = await tx.customer.upsert({where: {userId: owner}, update: {}, create: {userId: owner}, select: {id: true}});
    const current = before.address;
    if (current?.hasOthers && (edit.kind === 'checkout' || edit.kind === 'update' || edit.kind === 'delete') &&
        !edit.replaceOthers) return {status: 'changed'};
    if (edit.kind === 'notification') {
      if (!before.contacts[edit.method]) return {status: 'invalid'};
      await tx.customer.update({where: {id: customer.id}, data: {notificationMethod: edit.method}});
    } else if (edit.kind === 'names' || edit.kind === 'checkout') {
      const revision = edit.kind === 'checkout' ? forCheckout(before).revision : before.revision;
      if (revision !== edit.revision) return {status: 'changed'};
      const {given, family, middle} = edit.kind === 'names' ? edit.names : edit.details.names;
      const contacts = edit.kind === 'checkout' ? edit.details.contacts : null;
      await tx.customer.update({where: {id: customer.id}, data: {
        firstName: given, lastName: family, middleName: middle || null,
        ...(contacts && orderContacts(contacts, before.notificationMethod))
      }});
      await tx.user.update({where: {id: owner}, data: {name: [given,middle,family].filter(Boolean).join(' ')}});
      if (edit.kind === 'checkout') await saveAddress(tx, customer.id, current, edit.details.fields);
    } else if (edit.kind === 'create') {
      // Only an exact replay may succeed once this customer already has an address.
      if (current) {
        if (current.id !== edit.id || !addressMatches(current, edit.fields)) return {status: 'changed'};
      } else {
        const added = await tx.customerAddress.createMany({
          data: {customerId: customer.id, id: edit.id, ...addressData(edit.fields)}, skipDuplicates: true
        });
        if (!added.count) return {status: 'changed'};
      }
    } else {
      if (!current || current.id !== edit.id || current.revision !== edit.revision) return {status: 'changed'};
      if (edit.kind === 'delete') await tx.customerAddress.deleteMany({where: {customerId: customer.id}});
      else await saveAddress(tx, customer.id, current, edit.fields);
    }
    const profile = await readProfile(tx, owner);
    return profile ? {status: 'saved', profile} : {status: 'sessionChanged'};
  });
}
