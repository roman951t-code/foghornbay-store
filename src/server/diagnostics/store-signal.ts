import 'server-only';
import type {Failure} from './failure';

type Signal = 'CATALOG_CONNECTION_RECOVERED' | 'CATALOG_CONNECTION_UNAVAILABLE' | 'HOME_CONTENT_UNAVAILABLE';
const last = new Map<string, number>();

// Only fixed codes and allowlisted templates. Bound log volume per worker
// without an extra network call, database write or access to request data.
export function storeSignal(signal: Signal | Failure) {
  try {
    const {code, route} = typeof signal === 'string' ? {code: signal, route: undefined} : signal;
    const key = code + (route ?? '');
    const now = Date.now();
    const previous = last.get(key);
    if (previous !== undefined && now - previous < 60_000) return;
    last.set(key, now);
    const entry = JSON.stringify({event: 'store-availability', code, route});
    if (code === 'CATALOG_CONNECTION_RECOVERED') console.warn(entry);
    else console.error(entry);
  } catch {
    // Diagnostics cannot decide whether a shopper gets a response.
  }
}
