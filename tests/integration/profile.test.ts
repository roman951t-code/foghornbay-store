import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import type {StoreSession} from '@/lib/auth';
import {blankAddress} from '@/lib/profile';
import {basket, buyer, db, pricedQuote, receiptData, setupCommerce, teardownCommerce} from './commerce-fixture';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({revalidatePath: vi.fn()}));
vi.mock('@/server/db', () => ({getDatabase: () => db}));
vi.mock('@/server/auth/store-session', () => ({readStoreAuth: async () => ({session})}));
const {readProfile, editProfile, forCheckout} = await import('@/server/account/profile');
const {saveProfile, saveCheckoutDetails} = await import('@/app/actions/profile');
const {readOrderHistory} = await import('@/server/orders/history');
let session: StoreSession = {status:'guest'};
beforeAll(setupCommerce, 30000);
afterAll(teardownCommerce);
const fields = {...blankAddress, city:'Kyiv', addressLine1:'1 Demo Street'};
const names = {given:'Example', family:'Buyer', middle:''};

describe('personal profile and delivery address', () => {
  it('returns only recipient fields to checkout on first render and after a save', async () => {
    const {userId, email} = await buyer();
    const before = forCheckout((await readProfile(db, userId))!);
    expect(before.contacts.email).toBe(email);
    const details = {fields, names, contacts: {email: 'recipient@example.test', phone: ''}};
    session = {status: 'guest'};
    expect(await saveCheckoutDetails(userId, before.revision, details)).toEqual({status: 'sessionChanged'});
    session = {status: 'authenticated', user: {id: userId, name: 'Example'}, expiresAt: '2100-01-01T00:00:00Z'};
    try {
      const result = await saveCheckoutDetails(userId, before.revision, details);
      if (result.status !== 'saved') throw new Error('Expected a saved recipient');
      const cabinet = (await readProfile(db, userId))!;
      expect(cabinet.email).toBe(email);
      expect(result.profile).toEqual(forCheckout(cabinet));
      expect(result.profile).toMatchObject({owner: userId, names, contacts: details.contacts, address: {fields}});
      for (const profile of [before, result.profile]) {
        expect(Object.keys(profile).sort()).toEqual(['address', 'contacts', 'names', 'owner', 'revision']);
      }
      expect(await saveCheckoutDetails(userId, before.revision, details)).toEqual({status: 'changed'});
    } finally {session = {status: 'guest'};}
  });

  it('reads existing account contacts, saves structured recipient names, and hides generated phone-login emails', async () => {
    const {userId,email} = await buyer();
    const previous = await readProfile(db,userId);
    expect(previous).toMatchObject({email, phone:'', names:{given:'',family:'',middle:''}, address:null});
    const result = await editProfile(db,userId,{kind:'names', names, revision:previous!.revision});
    expect(result).toMatchObject({status:'saved',profile:{names}});
    expect(await db.user.findUnique({where:{id:userId}})).toMatchObject({name:'Example Buyer',email});
    expect(await editProfile(db,userId,{kind:'names',names:{...names,family:'Stale'},revision:previous!.revision})).toEqual({status:'changed'});
    await db.user.update({where:{id:userId}, data:{email:randomUUID()+'@phone.store.invalid',phoneNumber:'+380000000000'}});
    expect(await readProfile(db,userId)).toMatchObject({email:'',phone:'+380000000000'});
  });

  it('refuses direct cabinet contact changes without verification', async () => {
    const {userId} = await buyer();
    const before = (await readProfile(db, userId))!;
    const contacts = {email: 'other@example.test', phone: '+14155550182'};
    expect(await editProfile(db, userId, {kind: 'contacts', revision: before.contactRevision.email, contacts}))
      .toEqual({status: 'invalid'});
    expect(await readProfile(db, userId)).toEqual(before);
  });

  it('saves checkout details atomically, updates one address in place and respects contact availability', async () => {
    const {userId, customerId, email} = await buyer();
    const before = (await readProfile(db, userId))!;
    const method = (method: string) => editProfile(db, userId, {kind: 'notification', method});
    expect(before.contacts).toEqual({email, phone: ''});
    expect(before.notificationMethod).toBe('email');
    expect(await method('phone')).toEqual({status: 'invalid'});
    expect(await method('unsupported')).toEqual({status: 'invalid'});
    const contacts = {email: 'orders@example.test', phone: '+14155550184'};
    const save = {kind: 'checkout', revision: forCheckout(before).revision, details: {fields, contacts, names}};
    for (const invalid of [{contacts: {email: '', phone: ''}}, {contacts: {...contacts, phone: '123'}},
      {names: {...names, family: ' '}}, {fields: {...fields, city: ''}}, {fields: {...fields, countryCode: 'ZZ'}}]) {
      expect(await editProfile(db, userId, {...save, details: {...save.details, ...invalid}})).toEqual({status: 'invalid'});
    }
    expect(await readProfile(db, userId)).toEqual(before);
    const saved = await editProfile(db, userId, save);
    if (saved.status !== 'saved') throw new Error('Save failed');
    expect(saved.profile).toMatchObject({names, email, contacts, address: {fields}});
    expect(await db.user.findUnique({where: {id: userId}})).toMatchObject({email, phoneNumber: null});
    expect(await method('phone')).toMatchObject({status: 'saved', profile: {notificationMethod: 'phone'}});
    expect(await editProfile(db, userId, save)).toEqual({status: 'changed'});
    const next = {...save, revision: forCheckout(saved.profile).revision};
    expect(await editProfile(db, userId, next)).toMatchObject({status: 'saved', profile: {notificationMethod: 'phone'}});
    expect(await db.customerAddress.count({where: {customerId}})).toBe(1);
    const changed = {...next, details: {names, contacts: {...contacts, phone: ''}, fields: {...fields, city: 'Lviv'}}};
    expect(await editProfile(db, userId, changed)).toMatchObject({status: 'saved', profile: {notificationMethod: 'email'}});
    expect(await db.customerAddress.findMany({where: {customerId}})).toMatchObject([
      {id: saved.profile.address!.id, city: 'Lviv'}
    ]);
    expect(await method('phone')).toEqual({status: 'invalid'});
  });

  it('allows only one distinct creation across tabs and allows adding again after deletion', async () => {
    const {userId, customerId} = await buyer();
    const create = () => editProfile(db, userId, {kind: 'create', id: randomUUID(), fields});
    const results = await Promise.all([create(), create()]);
    expect(results.map(result => result.status).sort()).toEqual(['changed', 'saved']);
    expect((await create()).status).toBe('changed');
    expect(await db.customerAddress.count({where: {customerId}})).toBe(1);
    const {id, revision} = (await readProfile(db, userId))!.address!;
    expect(await editProfile(db, userId, {kind: 'delete', id, revision})).toMatchObject({status: 'saved', profile: {address: null}});
    expect((await create()).status).toBe('saved');
    expect(await db.customerAddress.count({where: {customerId}})).toBe(1);
  });

  it('rejects a stale checkout after a cabinet address edit or deletion without changing the recipient', async () => {
    const {userId, email} = await basket();
    const before = forCheckout((await readProfile(db, userId))!);
    const details = {fields, names, contacts: {email, phone: ''}};
    const {id, revision} = before.address!;
    const edit = await editProfile(db, userId, {kind: 'update', id, revision, fields: {...fields, city: 'New town'}});
    if (edit.status !== 'saved') throw new Error('Expected a saved address');
    expect(await editProfile(db, userId, {kind: 'checkout', revision: before.revision, details})).toEqual({status: 'changed'});
    expect(await readProfile(db, userId)).toEqual(edit.profile);
    const next = forCheckout(edit.profile);
    expect((await editProfile(db, userId, {kind: 'delete', id, revision: next.address!.revision})).status).toBe('saved');
    expect(await editProfile(db, userId, {kind: 'checkout', revision: next.revision, details})).toEqual({status: 'changed'});
    expect((await readProfile(db, userId))!.address).toBeNull();
  });

  it.each(['update', 'checkout', 'delete'])('requires confirmation to consolidate older addresses on %s', async kind => {
    const {userId, customerId, email} = await buyer();
    const other = await basket();
    const first = await db.customerAddress.create({data: {customerId, ...fields}});
    const hidden = await db.customerAddress.create({data: {customerId, ...fields, city: 'Lviv'}});
    const profile = (await readProfile(db, userId))!;
    expect(profile.address).toMatchObject({id: first.id, fields, hasOthers: true});
    const {id, revision} = profile.address!;
    expect(await editProfile(db, userId, {kind: 'delete', id: hidden.id, revision, replaceOthers: true})).toEqual({status: 'changed'});
    const changed = {...fields, city: 'Z town'};
    const input = kind === 'checkout'
      ? {kind, revision: forCheckout(profile).revision, details: {fields: changed, names, contacts: {email, phone: ''}}}
      : {kind, id, revision, ...(kind === 'update' && {fields: changed})};
    expect(await editProfile(db, userId, input)).toEqual({status: 'changed'});
    expect(await db.customerAddress.count({where: {customerId}})).toBe(2);
    expect(await editProfile(db, userId, {...input, replaceOthers: true})).toMatchObject({
      status: 'saved', profile: {address: kind === 'delete' ? null : {id, fields: changed, hasOthers: false}}
    });
    expect(await db.customerAddress.count({where: {customerId}})).toBe(kind === 'delete' ? 0 : 1);
    expect((await readProfile(db, other.userId))!.address?.id).toBe(other.address.id);
  });

  it('rejects invalid fields and attempted ownership overrides before writing', async () => {
    const {userId,customerId} = await buyer();
    for (const patch of [{countryCode:'ZZ'},{city:'  '},{addressLine1:''},{postalCode:'X'.repeat(33)},{customerId}]) {
      expect(await editProfile(db,userId,{kind:'create',id:randomUUID(),fields:{...fields,...patch}})).toEqual({status:'invalid'});
    }
    const revision = (await readProfile(db,userId))!.revision;
    expect(await editProfile(db,userId,{kind:'names',revision,names:{...names,given:'  '}})).toEqual({status:'invalid'});
    expect(await db.customerAddress.count({where:{customerId}})).toBe(0);
  });

  it('replays an address creation, rejects stale concurrent edits, and clears optional fields on update', async () => {
    const {userId,customerId} = await buyer(), id = randomUUID();
    const create = () => editProfile(db,userId,{kind:'create',id,fields:{...fields, region:'Kyiv region'}});
    expect((await Promise.all([create(),create()])).map(r=>r.status)).toEqual(['saved','saved']);
    expect(await db.customerAddress.count({where:{customerId}})).toBe(1);
    const revision = (await readProfile(db,userId))!.address!.revision;
    const edits = await Promise.all(['DE','CA'].map(countryCode=>editProfile(db,userId,{kind:'update',id,revision,fields:{...fields,countryCode}})));
    expect(edits.map(r=>r.status).sort()).toEqual(['changed','saved']);
    expect(await db.customerAddress.findUnique({where:{id}})).toMatchObject({region:null});
    expect(await editProfile(db,userId,{kind:'delete',id,revision})).toEqual({status:'changed'});
    expect((await create()).status).toBe('changed');
    const current = (await readProfile(db,userId))!.address!;
    expect(await editProfile(db,userId,{kind:'delete',id,revision:current.revision})).toMatchObject({status:'saved',profile:{address:null}});
  });

  it('isolates private reads, edit and delete IDs, create replays, and stale account tabs', async () => {
    const a = await buyer(), b = await buyer(), id = randomUUID();
    await editProfile(db,a.userId,{kind:'create',id,fields});
    const rev = (await readProfile(db,a.userId))!.address!.revision;
    expect((await readProfile(db,b.userId))!.address).toBeNull();
    for (const input of [{kind:'delete',id,revision:rev},{kind:'update',id,revision:rev,fields},{kind:'create',id,fields}]) {
      expect(await editProfile(db,b.userId,input)).toEqual({status:'changed'});
    }
    const edit = {kind:'delete' as const,id,revision:rev};
    for (const actor of [{status:'guest'} as const,{status:'authenticated' as const,user:{id:b.userId,name:'B'},expiresAt:'2100-01-01T00:00:00Z'}]){
      session=actor; expect(await saveProfile(a.userId,edit)).toEqual({status:'sessionChanged'});
    }
    expect(await db.customerAddress.findUnique({where:{id}})).toMatchObject({customerId:a.customerId});
  });

  it('retains the original order address when a saved address changes and is removed', async () => {
    const a = await basket();
    const order = await db.order.create({data:receiptData(a, await pricedQuote(a))});
    const old = (await readProfile(db,a.userId))!.address!;
    const changed = await editProfile(db,a.userId,{kind:'update',id:old.id,revision:old.revision,fields:{...fields,countryCode:'CA'}});
    if (changed.status !== 'saved') throw new Error('Expected updated address');
    await editProfile(db,a.userId,{kind:'delete',id:old.id,revision:changed.profile.address!.revision});
    const receipt = (await readOrderHistory(db,a.userId,'uk',1,order.id)).orders[0];
    expect(receipt.address).toMatchObject({countryCode:'UA',city:'Demo City',addressLine1:'1 Sample Street'});
  });
});
