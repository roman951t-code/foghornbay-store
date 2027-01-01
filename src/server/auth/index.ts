import 'server-only';
import {deployment} from '@/env/runtime';
import {getServerEnv} from '@/env/server';
import {getDatabase} from '@/server/db';
import {createHostedAuth, createStoreAuth} from './create-auth';
import {createHostedEmailDelivery} from './hosted-email';
import type {DeliverCode} from './delivery';

let auth: ReturnType<typeof createHostedAuth> | undefined;

function createAuth() {
  const env = getServerEnv();
  const db = getDatabase();
  if (deployment) return createHostedAuth(db, env, createHostedEmailDelivery(env));
  let send: DeliverCode | undefined;
  return createStoreAuth(db, env, async (message, owner) => {
    send ??= (await import('./delivery')).createCodeDelivery(env);
    await send(message, owner);
  }, async (email, phone, owner) => {
    const {removeLocalAuthMessages} = await import('./delivery');
    await removeLocalAuthMessages(email, phone, undefined, owner);
  });
}

export function getAuth() {
  return auth ??= createAuth();
}
