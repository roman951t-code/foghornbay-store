import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import type {StoreSession} from '@/lib/auth';
import {newsletterChallengeId} from '@/lib/newsletter';
import {buyer, db, setupCommerce, teardownCommerce} from './commerce-fixture';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({revalidatePath: vi.fn()}));
vi.mock('@/env/runtime', () => ({deployment: {stage: 'preview', origin: 'https://review--example-store.hosting.example.test'}}));
vi.mock('@/server/db', () => ({getDatabase: () => db}));
vi.mock('@/server/auth/store-session', () => ({readStoreAuth: async () => ({session})}));
vi.mock('@/server/auth/delivery', () => {
  throw new Error('Hosted newsletter actions must not initialize the local delivery adapter');
});
const {changeSubscription, confirmSubscriptionEmail, readSubscription} = await import('@/app/actions/account-preferences');
const {verifyNewsletterEmail} = await import('@/server/account/newsletter');

let session: StoreSession = {status: 'guest'};
beforeAll(setupCommerce, 30000);
afterAll(teardownCommerce);

function signIn(id: string) {
  session = {status: 'authenticated', user: {id, name: 'Demo'}, expiresAt: '2100-01-01T00:00:00Z'};
}

describe('hosted newsletter preferences', () => {
  it('requires a verified mailbox and separate owner consent, then allows unsubscribe', async () => {
    const {userId, email} = await buyer();
    const where = {userId};
    signIn(userId);
    expect(await readSubscription(userId)).toEqual({email, verified: false, subscribed: false});
    await expect(changeSubscription(userId, true)).rejects.toThrow('Verify');

    await db.user.update({where: {id: userId}, data: {emailVerified: true}});
    expect(await readSubscription(userId)).toEqual({email, verified: true, subscribed: false});
    expect(await db.newsletterPreference.count({where})).toBe(0);
    expect(await changeSubscription(userId, true)).toBe(true);
    expect(await readSubscription(userId)).toEqual({email, verified: true, subscribed: true});

    signIn((await buyer()).userId);
    await expect(readSubscription(userId)).rejects.toThrow('Account session changed');
    await expect(changeSubscription(userId, false)).rejects.toThrow('Account session changed');
    session = {status: 'guest'};
    await expect(changeSubscription(userId, false)).rejects.toThrow('Account session changed');
    signIn(userId);
    expect(await readSubscription(userId)).toMatchObject({subscribed: true});
    expect(await changeSubscription(userId, false)).toBe(false);
    expect(await readSubscription(userId)).toMatchObject({subscribed: false});
  });

  it('rejects both OTP steps before creating a challenge, verifying a mailbox or invoking delivery', async () => {
    const {userId, email} = await buyer();
    signIn(userId);
    const deliver = vi.fn(async () => {});
    for (const code of [null, '123456']) {
      expect(await confirmSubscriptionEmail(userId, email, code, 'uk')).toEqual({status: 'unavailable'});
      expect(await verifyNewsletterEmail(db, userId, email, code, 'en', 'fixture', deliver)).toEqual({status: 'unavailable'});
    }
    expect(deliver).not.toHaveBeenCalled();
    expect(await db.verification.count({where: {id: newsletterChallengeId(userId)}})).toBe(0);
    expect(await db.newsletterPreference.count({where: {userId}})).toBe(0);
    expect(await db.user.findUniqueOrThrow({where: {id: userId}})).toMatchObject({email, emailVerified: false});
  });
});
