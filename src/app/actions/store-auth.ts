'use server';

import {checkLimit} from '@/server/limits/store';

import {readStoreAuth} from '@/server/auth/store-session';

// Static documents resolve the shopper and enabled sign-in methods only after hydration.
export async function readDocumentSession() {
  if (await checkLimit('session')) throw new Error('Session temporarily unavailable');
  return readStoreAuth();
}
