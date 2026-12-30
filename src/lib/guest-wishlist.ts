import {savedBatchSize} from './wishlist-pages';
import {regexes} from 'zod';

const prefix = 'foghorn.wishlist.v1.';
const productId = regexes.uuid();

// A re-add gets its own key so acknowledging an older sign-in transfer cannot erase it.
export function guestWishes() {
  const entries: {key: string; id: string}[] = [];
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(prefix)) continue;
    const id = key.slice(prefix.length).split('.')[0].toLowerCase();
    if (productId.test(id)) entries.push({key, id});
  }
  return entries;
}

export function setGuestWish(id: string, present: boolean) {
  const existing = guestWishes().filter(entry => entry.id === id);
  if (!present) existing.forEach(entry => localStorage.removeItem(entry.key));
  else if (!existing.length) localStorage.setItem(prefix + id + '.' + crypto.randomUUID(), '1');
}

export async function mergeGuestWishlist(load: (ids: string[]) => Promise<string[]>, isCurrent = () => true,
  readMembership?: () => Promise<string[]>) {
  let snapshot: ReturnType<typeof guestWishes>;
  try { snapshot = guestWishes(); } catch { snapshot = []; }
  const keysById = new Map<string, string[]>();
  for (const {id, key} of snapshot) {
    const keys = keysById.get(id);
    if (keys) keys.push(key);
    else keysById.set(id, [key]);
  }
  const ids = [...keysById.keys()];
  const confirmed = new Set<string>();
  let account: string[] = [];
  // An empty snapshot still needs one read of the account's saved products.
  for (let offset = 0; offset === 0 || offset < ids.length; offset += savedBatchSize) {
    if (!isCurrent()) throw new Error('Wishlist transfer superseded');
    const batch = ids.slice(offset, offset + savedBatchSize).filter(id =>
      keysById.get(id)!.some(key => localStorage.getItem(key) !== null));
    account = await load(batch);
    const saved = new Set(account);
    for (const id of batch) if (saved.has(id)) confirmed.add(id);
  }
  if (!isCurrent()) throw new Error('Wishlist transfer superseded');
  if (readMembership) {
    account = await readMembership();
    if (!isCurrent()) throw new Error('Wishlist transfer superseded');
    const present = new Set(account);
    for (const id of confirmed) if (!present.has(id)) confirmed.delete(id);
  }
  // A later batch or its acknowledgement can fail after an earlier server commit.
  // Keep the whole snapshot for retry until every response has arrived.
  try {
    for (const {id, key} of snapshot) if (confirmed.has(id)) localStorage.removeItem(key);
  } catch {
    // Account writes already succeeded. Any keys left in storage are safe to retry.
  }
  return account;
}

export function isWishStorageChange(event: StorageEvent) {
  return event.storageArea === localStorage && (event.key === null || event.key.startsWith(prefix));
}
