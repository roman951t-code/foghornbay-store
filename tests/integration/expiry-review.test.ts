import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, expect, it} from 'vitest';
import {reviewExpiredAuth} from '../../scripts/rehearsal/expiry';
import {buyer, db, setupCommerce, teardownCommerce} from './commerce-fixture';

beforeAll(setupCommerce);
afterAll(teardownCommerce);

it('reports only bounded totals after 24 hours and leaves every row in place', async () => {
  const {userId} = await buyer();
  const now = new Date('2026-12-15T12:00:00Z');
  const cutoff = now.getTime() - 86_400_000;
  async function add(times: number[]) {
    await db.session.createMany({data: times.map(at => ({
      userId, id: randomUUID(), token: randomUUID(), expiresAt: new Date(at)
    }))});
    await db.verification.createMany({data: times.map(at => ({
      id: randomUUID(), identifier: randomUUID(), value: randomUUID(), expiresAt: new Date(at)
    }))});
  }
  await add([cutoff - 1, cutoff, cutoff + 1, now.getTime() + 1]);
  expect(await reviewExpiredAuth(db, now)).toEqual({sessions: 2, verifications: 2});
  await add(Array(100).fill(cutoff));
  expect(await reviewExpiredAuth(db, now)).toEqual({sessions: 100, verifications: 100});
  expect(await db.session.count()).toBe(104);
  expect(await db.verification.count()).toBe(104);
});
