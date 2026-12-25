import 'server-only';
import {headers} from 'next/headers';
import {deployment} from '@/env/runtime';
import {getServerEnv} from '@/env/server';
import {sessionFromResponse, type AuthFeatures, type StoreSession} from '@/lib/auth';
import {getAuth} from '.';

export async function readStoreAuth(): Promise<{session: StoreSession; features: AuthFeatures}> {
  // Request access stays outside the catch so Next.js can defer this to request time.
  const requestHeaders = await headers();
  const env = getServerEnv();
  const features = {hosted: Boolean(deployment),
    google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET), localEmail: !deployment && env.EMAIL_PROVIDER === 'test'};
  try {
    return {session: sessionFromResponse(await getAuth().api.getSession({headers: requestHeaders})), features};
  } catch {
    return {session: {status: 'unavailable'}, features};
  }
}
