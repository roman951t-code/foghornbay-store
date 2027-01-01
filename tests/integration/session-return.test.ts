import {expect, it} from 'vitest';
import type {StoreSession} from '@/lib/auth';
import {canSkipSessionCheck} from '@/lib/session-return';

const start = Date.UTC(2027, 0, 1);
const guest = {status: 'guest'} as const;
const buyer = {
  status: 'authenticated', user: {id: 'buyer', name: 'Buyer'},
  expiresAt: new Date(start + 3_600_000).toISOString()
} as const;

it('measures returns from the last check without sliding the deadline on every focus', () => {
  for (const prefix of ['', '/uk', '/en']) {
    for (const path of ['/', '/catalog', '/c/audio', '/p/rill-podcast']) {
      for (const [session, limit] of [[guest, 300_000], [buyer, 60_000]] as const) {
        expect(canSkipSessionCheck(session, start, start + limit - 1, prefix + path)).toBe(true);
        expect(canSkipSessionCheck(session, start, start + limit, prefix + path)).toBe(false);
      }
    }
  }
});

it('never delays an unknown, unavailable or expired session or trusts a backwards clock', () => {
  const skip = (session: StoreSession) => canSkipSessionCheck(session, start, start + 10, '/catalog');
  expect(skip({status: 'unavailable'})).toBe(false);
  expect(skip({...buyer, expiresAt: new Date(start + 10).toISOString()})).toBe(false);
  expect(skip({...buyer, expiresAt: 'invalid'})).toBe(false);
  expect(canSkipSessionCheck(guest, null, start, '/')).toBe(false);
  expect(canSkipSessionCheck(buyer, start, start - 1, '/')).toBe(false);
});

it('rechecks personal pages, checkout and unknown routes even immediately after a successful check', () => {
  for (const path of ['/cabinet', '/uk/cabinet/reviewed', '/checkout', '/uk/checkout/success/order',
    '/cart', '/wishlist', '/terms', '/other']) {
    for (const session of [guest, buyer]) expect(canSkipSessionCheck(session, start, start + 1, path)).toBe(false);
  }
});
