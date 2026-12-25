import {randomUUID} from 'node:crypto';
import {expect, it, vi} from 'vitest';
import type {StoreSession} from '@/lib/auth';
import {blankAddress} from '@/lib/profile';
import * as account from '@/app/actions/account-preferences';
import * as cart from '@/app/actions/cart-products';
import * as presentation from '@/app/actions/cart-presentation';
import * as profile from '@/app/actions/profile';
import * as review from '@/app/actions/product-review';
import * as saved from '@/app/actions/wishlist';
import {cancelOrder} from '@/app/actions/cancel-order';
import {reorderItems} from '@/app/actions/reorder';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({revalidatePath: vi.fn()}));
vi.mock('@/server/auth/store-session', () => ({readStoreAuth: async () => ({session})}));
vi.mock('@/server/db', () => ({getDatabase: () => ({})}));
vi.mock('@/server/limits/store', () => ({checkLimit: capacity, requireCapacity: capacity}));
const {capacity} = vi.hoisted(() => ({capacity: vi.fn()}));
let session: StoreSession;

// A form opened by one shopper can still be visible while a different tab signs out.
it.each(['signed out', 'changed shopper'])('stops stale account actions before reserving work after a %s event', async event => {
  const owner = randomUUID(), id = randomUUID();
  session = event === 'signed out' ? {status: 'guest'} :
    {status: 'authenticated', user: {id: randomUUID(), name: 'Second'}, expiresAt: '2100-01-01T00:00:00Z'};
  const lines = [{variantId: id, quantity: 1}];
  const fields = {...blankAddress, city: 'Town', addressLine1: 'Test Street'};
  const details = {fields, contacts: {email: 'test@example.test', phone: ''}, names: {given: 'First', family: 'Shopper', middle: ''}};
  capacity.mockClear();
  for (const read of [
    () => account.trackVisit(owner, id, 'en'), () => account.clearHistory(owner), () => account.readSubscription(owner),
    () => account.changeSubscription(owner, false), () => account.confirmSubscriptionEmail(owner, details.contacts.email, null, 'en'),
    () => cart.readAccountCart(owner), () => cart.mergeAccountCart(owner, {id, lines, locale: 'uk'}, '1'),
    () => presentation.readCartPresentationBatch(owner, 'uk', {lines, version: '1'}),
    () => presentation.readCartCoupon(owner, 'DEMO', null),
    () => saved.loadWishlist(owner, [id]), () => saved.readSavedIds(owner), () => saved.readSavedLinks(owner, 'en', 'arco'),
    () => saved.setSavedProduct(owner, id, 'en', true), () => saved.clearSavedProducts(owner),
    () => saved.readSavedPage('en', [], owner, 1, 16, 'newest')
  ]) await expect(read()).rejects.toThrow(/session changed/i);
  expect(await cart.setCartQuantity(owner, 'en', {...lines[0], version: '1'})).toBe('sessionChanged');
  expect(await cart.clearStoreCart(owner, '1')).toBe('sessionChanged');
  expect(await cancelOrder(owner, id)).toBe('sessionChanged');
  expect(await reorderItems(owner, 'uk', id, randomUUID())).toEqual({status: 'sessionChanged'});
  expect(await profile.saveProfile(owner, {kind: 'create', id, fields})).toEqual({status: 'sessionChanged'});
  expect(await profile.saveCheckoutDetails(owner, '0'.repeat(64), details)).toEqual({status: 'sessionChanged'});
  expect(await review.submitProductReview(owner, id, {locale: 'en', rating: 5, comment: 'Useful'})).toBe('reviewSignIn');
  expect(await review.changeProductReview(owner, id, new Date().toISOString(), null)).toBe('reviewSignIn');
  if (event === 'changed shopper') await expect(saved.readGuestRanks('uk', [id])).rejects.toThrow(/session changed/i);
  expect(capacity).not.toHaveBeenCalled();
});

it('never falls back to guest access when the session cannot be resolved', async () => {
  session = {status: 'unavailable'};
  const id = randomUUID();
  const line = {variantId: id, quantity: 1, version: '1'};
  capacity.mockClear();
  for (const expected of [null, randomUUID()]) {
    await expect(saved.readSavedPage('en', [id], expected, 1, 16, 'newest')).rejects.toThrow(/session changed/i);
    await expect(presentation.readCartCoupon(expected, 'DEMO', null)).rejects.toThrow(/session changed/i);
    expect(await cart.setCartQuantity(expected, 'en', line)).toBe('failed');
    expect(await cart.clearStoreCart(expected, '1')).toBe('failed');
  }
  await expect(saved.readGuestRanks('uk', [id])).rejects.toThrow(/session changed/i);
  expect(capacity).not.toHaveBeenCalled();
});
