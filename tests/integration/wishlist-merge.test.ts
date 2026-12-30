import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {guestWishes, mergeGuestWishlist, setGuestWish} from '@/lib/guest-wishlist';

// Browser Storage exposes saved keys as enumerable own properties.
class MemoryStorage implements Storage {
  get length() { return Object.keys(this).length; }
  key(index: number): string | null { return Object.keys(this)[index] ?? null; }
  getItem(key: string): string | null {
    return Object.hasOwn(this, key) ? String(Reflect.get(this, key)) : null;
  }
  setItem(key: string, value: string) {
    Object.defineProperty(this, key, {configurable: true, enumerable: true, writable: true, value});
  }
  removeItem(key: string) { Reflect.deleteProperty(this, key); }
  clear() { for (const key of Object.keys(this)) this.removeItem(key); }
}

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

beforeEach(() => { vi.stubGlobal('localStorage', new MemoryStorage()); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('guest wishlist transfer', () => {
  it('keeps the whole snapshot on a lost second response and retries by set union', async () => {
    const privateId = id(500);
    const products = Array.from({length: 201}, (_, index) => id(index + 1));
    for (const product of products) setGuestWish(product, true);
    const snapshot = guestWishes();
    const account = new Set([privateId, products[0]]);
    const union = (batch: string[]) => {
      for (const product of batch) account.add(product);
      return [...account];
    };
    const lostReply = vi.fn(async (batch: string[]) => {
      const ids = union(batch);
      if (batch.includes(products[200])) throw new Error('Connection interrupted after commit');
      return ids;
    });
    await expect(mergeGuestWishlist(lostReply)).rejects.toThrow();
    expect(lostReply.mock.calls.map(([batch]) => batch.length)).toEqual([200, 1]);
    expect(guestWishes()).toEqual(snapshot);

    const retry = vi.fn(async (batch: string[]) => union(batch));
    expect(new Set(await mergeGuestWishlist(retry))).toEqual(new Set([privateId, ...products]));
    expect(retry.mock.calls.map(([batch]) => batch.length)).toEqual([200, 1]);
    expect(guestWishes()).toEqual([]);
    expect(account.size).toBe(202);
  });

  it('removes only confirmed snapshot keys while another tab edits guest storage', async () => {
    const confirmed = id(1), replaced = id(2), unavailable = id(3), addedLater = id(4), accountOnly = id(5);
    for (const product of [confirmed, replaced, unavailable]) setGuestWish(product, true);
    // Two tabs can independently add the same product before seeing each other's entry.
    localStorage.setItem('foghorn.wishlist.v1.' + confirmed + '.' + id(100), '1');
    localStorage.setItem('theme', 'dark');
    localStorage.setItem('foghorn.wishlist.v1.invalid.token', '1');
    const invalidKeys = ['00000000-0000-f000-8000-000000000101', '00000000-0000-4000-7000-000000000102']
      .map(product => 'foghorn.wishlist.v1.' + product + '.' + id(100));
    for (const key of invalidKeys) localStorage.setItem(key, '1');
    const oldKeys = guestWishes().filter(entry => entry.id === confirmed || entry.id === replaced);
    const load = vi.fn(async (batch: string[]) => {
      expect(batch.slice().sort()).toEqual([confirmed, replaced, unavailable]);
      setGuestWish(replaced, false);
      setGuestWish(replaced, true);
      setGuestWish(addedLater, true);
      return [confirmed, replaced, accountOnly];
    });
    expect(await mergeGuestWishlist(load)).toContain(accountOnly);
    expect(load).toHaveBeenCalledOnce();
    expect(guestWishes().map(entry => entry.id).sort()).toEqual([replaced, unavailable, addedLater]);
    for (const entry of oldKeys) expect(localStorage.getItem(entry.key)).toBeNull();
    expect(localStorage.getItem('theme')).toBe('dark');
    expect(localStorage.getItem('foghorn.wishlist.v1.invalid.token')).toBe('1');
    for (const key of invalidKeys) expect(localStorage.getItem(key)).toBe('1');
  });

  it('honors another tab removing an unsent item between batches', async () => {
    const products = Array.from({length: 202}, (_, index) => id(index + 1));
    for (const product of products) setGuestWish(product, true);
    const removed = products[200], retained = products[201];
    const account = new Set<string>();
    const load = vi.fn(async (batch: string[]) => {
      if (!account.size) setGuestWish(removed, false);
      for (const product of batch) account.add(product);
      return [...account];
    });
    const merged = await mergeGuestWishlist(load);
    expect(load.mock.calls.map(([batch]) => batch)).toEqual([products.slice(0, 200), [retained]]);
    expect(merged).not.toContain(removed);
    expect(guestWishes()).toEqual([]);
  });

  it('preserves the guest snapshot when the account changes during the last request', async () => {
    for (let n = 1; n <= 201; n++) setGuestWish(id(n), true);
    const snapshot = guestWishes();
    let current = true;
    const load = vi.fn(async (batch: string[]) => {
      if (batch.includes(id(201))) current = false;
      return batch;
    });
    await expect(mergeGuestWishlist(load, () => current)).rejects.toThrow();
    expect(load).toHaveBeenCalledTimes(2);
    expect(guestWishes()).toEqual(snapshot);
  });

  it('reads the existing account when the guest list is empty and keeps it private', async () => {
    const accountOnly = id(1);
    const load = vi.fn(async () => [accountOnly]);
    expect(await mergeGuestWishlist(load)).toEqual([accountOnly]);
    expect(load).toHaveBeenCalledWith([]);
    expect(guestWishes()).toEqual([]);
  });
});
