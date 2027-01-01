import type {StoreSession} from './auth';
import {isPublicCatalogPath} from './catalog-cache';

// Only coalesce passive tab returns on public pages that also refresh server offers.
// Never use this decision to authorize a read or mutation.
export function canSkipSessionCheck(session: StoreSession, checkedAt: number | null, now: number, pathname: string) {
  if (checkedAt === null || now < checkedAt || !isPublicCatalogPath(pathname)) return false;
  const age = now - checkedAt;
  if (session.status === 'guest') return age < 300_000;
  return session.status === 'authenticated' && age < 60_000 && Date.parse(session.expiresAt) > now;
}
