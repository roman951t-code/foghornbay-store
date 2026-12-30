import {z} from 'zod';
import {routing, type StoreLocale} from '@/i18n/routing';

const prefix = 'foghorn-reorder-v1:';
const attempt = z.object({key: z.uuid(), locale: z.enum(routing.locales)});
const ownerPrefix = (owner: string) => prefix + encodeURIComponent(owner) + ':';

export function startReorder(owner: string, orderId: string, locale: StoreLocale) {
  const slot = ownerPrefix(owner) + orderId;
  const raw = sessionStorage.getItem(slot);
  if (raw) {
    const saved = attempt.parse(JSON.parse(raw));
    return saved;
  }
  const next = {key: crypto.randomUUID(), locale};
  sessionStorage.setItem(slot, JSON.stringify(next));
  return next;
}

export function finishReorder(owner: string, orderId: string) {
  try { sessionStorage.removeItem(ownerPrefix(owner) + orderId); }
  catch { /* Retaining the original request makes the next retry safe. */ }
}

export function discardOtherReorders(owner: string | null) {
  try {
    const keep = owner && ownerPrefix(owner);
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(prefix) && (!keep || !key.startsWith(keep))) sessionStorage.removeItem(key);
    }
  } catch { /* Tab storage can be disabled. */ }
}
