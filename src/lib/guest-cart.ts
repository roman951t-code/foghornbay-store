import type {StoreLocale} from '@/i18n/routing';
import {cartBatchSize, cartEdit, cartTransfer, editedQuantity, editFeedback,
  type CartEdit, type CartLine, type CartSnapshot, type CartTransfer, type TransferResult} from './cart';

function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });
}

type Stores = {lines: IDBObjectStore; meta: IDBObjectStore; transfers: IDBObjectStore};

class GuestCartStorageUnavailable extends Error {}

async function openGuestCart() {
  try {
    if (typeof indexedDB === 'undefined') throw new GuestCartStorageUnavailable();
    return await openDatabase();
  } catch (error) {
    if (error instanceof DOMException && (error.name === 'SecurityError' || error.name === 'InvalidStateError')) {
      throw new GuestCartStorageUnavailable();
    }
    throw error;
  }
}

async function openDatabase() {
  const open = indexedDB.open('foghorn-guest-cart', 2);
  open.onupgradeneeded = () => {
    const db = open.result;
    // Version 1 already stored {variantId, quantity} under the variant ID.
    if (!db.objectStoreNames.contains('lines')) db.createObjectStore('lines', {keyPath: 'variantId'});
    db.createObjectStore('meta');
    db.createObjectStore('transfers', {keyPath: 'batch.id'}).createIndex('owner', 'owner');
  };
  return request(open);
}

async function withCart<T>(mode: IDBTransactionMode, work: (stores: Stores) => Promise<T>): Promise<T> {
  const db = await openGuestCart();
  db.onversionchange = () => db.close();
  const tx = db.transaction(['lines', 'meta', 'transfers'], mode);
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Guest cart transaction aborted'));
  });
  try {
    const [result] = await Promise.all([
      work({lines: tx.objectStore('lines'), meta: tx.objectStore('meta'), transfers: tx.objectStore('transfers')}), done
    ]);
    return result;
  } catch (error) {
    try { tx.abort(); } catch { /* A failed request may already have aborted the transaction. */ }
    throw error;
  } finally {
    db.close();
  }
}

async function version(meta: IDBObjectStore): Promise<string> {
  return (await request(meta.get('version'))) ?? '0';
}

export function readGuestCart(): Promise<CartSnapshot> {
  return withCart('readonly', async ({lines, meta}) => ({
    version: await version(meta), lines: await request<CartLine[]>(lines.getAll())
  }));
}

export function changeGuestCartLine(input: CartEdit, isCurrent = () => true) {
  const edit = cartEdit.parse(input);
  return withCart('readwrite', async ({lines, meta}) => {
    const revision = await version(meta);
    if (revision !== edit.version) return 'cartChanged' as const;
    const line: CartLine | undefined = await request(lines.get(edit.variantId));
    if (!isCurrent()) return 'sessionChanged' as const;
    const current = line?.quantity ?? 0;
    const next = editedQuantity(current, edit.quantity);
    if (next !== current) {
      if (next === 0) lines.delete(edit.variantId);
      else lines.put({variantId: edit.variantId, quantity: next});
      meta.put(String(BigInt(revision) + 1n), 'version');
    }
    return editFeedback(current, next);
  });
}

function ensureCurrent(isCurrent: () => boolean) {
  if (!isCurrent()) throw new Error('Cart session changed');
}

function pendingTransfer(userId: string, locale: StoreLocale, isCurrent: () => boolean) {
  return withCart('readwrite', async ({lines, transfers, meta}) => {
    const pending = await request(transfers.index('owner').get(userId));
    if (pending) return pending.batch as CartTransfer;
    const snapshot: CartLine[] = await request(lines.getAll());
    if (!snapshot.length) return null;
    const revision = await version(meta);
    ensureCurrent(isCurrent);
    // Bind the whole snapshot, including unsent batches, to the account in one transaction.
    const batches: CartTransfer[] = [];
    for (let offset = 0; offset < snapshot.length; offset += cartBatchSize) {
      const batch = cartTransfer.parse({id: crypto.randomUUID(), locale, lines: snapshot.slice(offset, offset + cartBatchSize)});
      batches.push(batch);
      transfers.add({owner: userId, batch});
    }
    lines.clear();
    meta.put(String(BigInt(revision) + 1n), 'version');
    return batches[0];
  });
}

export async function discardDeletedCartTransfers(userId: string) {
  await withCart('readwrite', async ({transfers}) => {
    const ids = await request(transfers.index('owner').getAllKeys(userId));
    for (const id of ids) transfers.delete(id);
  });
}

function acknowledge(userId: string, id: string, isCurrent: () => boolean) {
  return withCart('readwrite', async ({transfers}) => {
    const pending = await request(transfers.get(id));
    ensureCurrent(isCurrent);
    if (pending?.owner !== userId) return false;
    transfers.delete(id);
    return true;
  });
}

export async function loadMergedCart(userId: string, locale: StoreLocale, read: () => Promise<CartSnapshot>,
  merge: (batch: CartTransfer, version: string) => Promise<TransferResult>, isCurrent: () => boolean, changed: () => void) {
  // Verify the live account before binding a guest batch to it.
  let cart = await read();
  for (;;) {
    ensureCurrent(isCurrent);
    // A browser can deny guest storage even when the server has a valid account cart.
    // Nothing has been transferred or acknowledged if opening the database failed.
    const batch = await pendingTransfer(userId, locale, isCurrent).catch(error => {
      if (error instanceof GuestCartStorageUnavailable) return null;
      throw error;
    });
    if (!batch) return cart;
    ensureCurrent(isCurrent);
    let result = await merge(batch, cart.version);
    if (result.status === 'cartChanged') {
      cart = await read();
      ensureCurrent(isCurrent);
      result = await merge(batch, cart.version);
    }
    if (result.status !== 'merged') throw new Error('Cart transfer could not be confirmed');
    if (await acknowledge(userId, batch.id, isCurrent)) changed();
    cart = await read();
  }
}

export function clearGuestCart(expectedVersion: string, isCurrent: () => boolean) {
  return withCart('readwrite', async ({lines, meta}) => {
    const revision = await version(meta);
    if (revision !== expectedVersion) return 'cartChanged' as const;
    if (await request(lines.count())) {
      if (!isCurrent()) return 'sessionChanged' as const;
      lines.clear();
      meta.put(String(BigInt(revision) + 1n), 'version');
    }
    return 'removed' as const;
  });
}
