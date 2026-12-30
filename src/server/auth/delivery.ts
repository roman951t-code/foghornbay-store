import 'server-only';
import {internalEmail} from '@/server/auth/contact';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, rename, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {ServerEnv} from '@/env/schema';
import type {StoreLocale} from '@/i18n/routing';
import en from '../../../messages/en.json';
import {codeLifetimeSeconds} from '@/lib/auth';
import {createLocalEmailDelivery} from './hosted-email';
import {localAuthOrigin} from './local-code';
import {newsletterCodePurpose} from '@/lib/newsletter';

type EmailPurpose = keyof typeof en.AuthEmail.subject;
export type AuthMessage = {
  to: string;
  code: string;
} & ({channel: 'sms'} | {channel: 'email'; purpose: EmailPurpose; locale: StoreLocale});

export type DeliverCode = (message: AuthMessage, inboxOwner?: string) => Promise<void>;

function inboxFile(inbox: string, purpose: string, to: string) {
  const key = createHash('sha256').update(purpose + ':' + to).digest('hex');
  return join(inbox, purpose + '-' + key + '.json');
}

export async function removeLocalAuthMessages(email: string, phone: string | null, inbox = join(process.cwd(), '.local/auth-inbox'), owner?: string) {
  const files = Object.keys(en.AuthEmail.subject).filter(purpose => purpose !== newsletterCodePurpose).map(purpose => inboxFile(inbox, purpose, email));
  if (owner) files.push(inboxFile(inbox, newsletterCodePurpose, owner),
    inboxFile(inbox, 'change-email', owner), inboxFile(inbox, 'phone-verification', owner));
  if (phone) files.push(inboxFile(inbox, 'phone-verification', phone));
  await Promise.all(files.map(file => rm(file, {force: true})));
}

export function createCodeDelivery(env: ServerEnv, inbox = join(process.cwd(), '.local/auth-inbox')): DeliverCode {
  const local = localAuthOrigin(env);
  const sendEmail = env.EMAIL_PROVIDER === 'resend' ? createLocalEmailDelivery(env) : null;
  return async (message, inboxOwner) => {
    if (message.channel === 'email' && internalEmail(message.to)) {
      throw new Error('This account has no deliverable email address.');
    }
    if (sendEmail && message.channel === 'email') return sendEmail(message);

    if (!local) throw new Error('The test inbox requires a loopback authentication URL.');
    // An atomic rename keeps concurrent recipients and partially written codes apart.
    const purpose = message.channel === 'email' ? message.purpose : 'phone-verification';
    await mkdir(inbox, {recursive: true, mode: 0o700});
    const temporary = join(inbox, randomUUID() + '.tmp');
    const expiresAt = new Date(Date.now() + codeLifetimeSeconds * 1000);
    await writeFile(temporary, JSON.stringify({...message, expiresAt}) + '\n', {flag: 'wx', mode: 0o600});
    await rename(temporary, inboxFile(inbox, purpose, inboxOwner ?? message.to));
  };
}
