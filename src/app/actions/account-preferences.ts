'use server';

import {requireCapacity} from '@/server/limits/store';

import {revalidatePath} from 'next/cache';
import {headers} from 'next/headers';
import {z} from 'zod';
import {routing} from '@/i18n/routing';
import {readStoreAuth} from '@/server/auth/store-session';
import {getDatabase} from '@/server/db';
import {getNewsletterState, setNewsletterPreference, verifyNewsletterEmail} from '@/server/account/newsletter';
import {getServerEnv} from '@/env/server';
import {canPrefillLocalCode} from '@/server/auth/local-code';
import {deployment} from '@/env/runtime';
import {clearProductViews, recordProductView} from '@/server/account/recently-viewed';

async function account(expectedOwner: string, operation: 'visits' | 'preferences' = 'preferences') {
  const {session} = await readStoreAuth();
  if (session.status !== 'authenticated' || session.user.id !== expectedOwner) throw new Error('Account session changed');
  await requireCapacity(operation, session.user.id);
  return session.user.id;
}

export async function trackVisit(expectedOwner: string, productId: string, locale: string) {
  const owner = await account(expectedOwner, 'visits');
  await recordProductView(getDatabase(), owner, z.uuid().parse(productId), z.enum(routing.locales).parse(locale));
  revalidatePath('/[locale]/cabinet/reviewed', 'page');
}

export async function clearHistory(expectedOwner: string) {
  await clearProductViews(getDatabase(), await account(expectedOwner));
  revalidatePath('/[locale]/cabinet/reviewed', 'page');
}

export async function readSubscription(expectedOwner: string) {
  return getNewsletterState(getDatabase(), await account(expectedOwner));
}

export async function confirmSubscriptionEmail(expectedOwner: string, address: string, code: string | null, locale: string) {
  // Hosted shoppers verify a mailbox through sign-in or the profile, never through newsletter enrollment.
  if (deployment) return {status: 'unavailable'} as const;
  const owner = await account(expectedOwner);
  const env = getServerEnv();
  const requestHeaders = await headers();
  const {createCodeDelivery} = await import('@/server/auth/delivery');
  const deliver = createCodeDelivery(env);
  let devOtp: string | undefined;
  const result = await verifyNewsletterEmail(getDatabase(), owner, address, code, z.enum(routing.locales).parse(locale),
    env.BETTER_AUTH_SECRET, async (message, inboxOwner) => {
      await deliver(message, inboxOwner);
      if (requestHeaders.get('host') === new URL(env.BETTER_AUTH_URL).host &&
          canPrefillLocalCode(env, requestHeaders, 'email')) devOtp = message.code;
    });
  return result.status === 'sent' && devOtp ? {...result, devOtp} : result;
}

export async function changeSubscription(expectedOwner: string, subscribed: boolean) {
  return setNewsletterPreference(getDatabase(), await account(expectedOwner), z.boolean().parse(subscribed));
}
