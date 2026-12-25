'use server';

import {checkLimit} from '@/server/limits/store';
import {revalidatePath} from 'next/cache';
import {readStoreAuth} from '@/server/auth/store-session';
import {reportFailure} from '@/server/diagnostics/report';
import {getDatabase} from '@/server/db';
import {editProfile, forCheckout} from '@/server/account/profile';
import type {CheckoutProfile, ProfileEdit, ProfileResult} from '@/lib/profile';

export async function saveCheckoutDetails(owner: string, revision: string, details: Extract<ProfileEdit, {kind: 'checkout'}>['details'],
  replaceOthers = false): Promise<ProfileResult<CheckoutProfile>> {
  const result = await saveProfile(owner, {kind: 'checkout', revision, details, replaceOthers});
  return result.status === 'saved' ? {status: 'saved', profile: forCheckout(result.profile)} : result;
}

export async function saveProfile(expectedOwner: string, edit: ProfileEdit): Promise<ProfileResult> {
  try {
    const {session} = await readStoreAuth();
    if (session.status === 'unavailable') return {status: 'failed'};
    if (session.status !== 'authenticated' || session.user.id !== expectedOwner) return {status: 'sessionChanged'};
    if (await checkLimit('profile', session.user.id)) return {status: 'failed'};
    const result = await editProfile(getDatabase(), session.user.id, edit);
    if (result.status === 'saved') {
      revalidatePath('/[locale]/cabinet', 'page');
      revalidatePath('/[locale]/checkout', 'page');
    }
    return result;
  } catch (error) {
    reportFailure('action', edit?.kind === 'checkout' ? '/[locale]/checkout' : '/[locale]/cabinet', error);
    return {status: 'failed'};
  }
}
