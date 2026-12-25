import 'server-only';
import {Resend} from 'resend';
import {z} from 'zod';
import {storefrontTarget} from '@/env/origins';
import {hostedSender, type ServerEnv} from '@/env/schema';
import {codeLifetimeSeconds} from '@/lib/auth';
import en from '../../../messages/en.json';
import uk from '../../../messages/uk.json';
import {internalEmail} from './contact';
import type {DeliverCode} from './delivery';
import {localAuthOrigin} from './local-code';

export function createHostedEmailDelivery(env: ServerEnv): DeliverCode {
  if (!storefrontTarget(env.BETTER_AUTH_URL) || env.EMAIL_ALLOWED_RECIPIENTS || !hostedSender(env.EMAIL_FROM ?? '')) {
    throw new Error('Hosted email requires a configured storefront and sender.');
  }
  return createSender(env);
}

export function createLocalEmailDelivery(env: ServerEnv): DeliverCode {
  const recipients = new Set(env.EMAIL_ALLOWED_RECIPIENTS.split(',').map(value => value.trim().toLowerCase()).filter(Boolean));
  if (!localAuthOrigin(env) || !recipients.size) throw new Error('Local email requires a loopback origin and an allowlist.');
  return createSender(env, recipients);
}

function createSender(env: ServerEnv, recipients?: Set<string>): DeliverCode {
  const from = env.EMAIL_FROM;
  if (env.EMAIL_PROVIDER !== 'resend' || !env.RESEND_API_KEY?.trim() || !from || process.env.RESEND_DEBUG === 'true') {
    throw new Error('Email delivery is unavailable.');
  }
  const resend = new Resend(env.RESEND_API_KEY, {baseUrl: 'https://api.resend.com'});
  return async message => {
    if (message.channel !== 'email' || !z.email().safeParse(message.to).success || internalEmail(message.to)) {
      throw new Error('A deliverable email address is required.');
    }
    if (recipients && !recipients.has(message.to.toLowerCase())) {
      throw new Error('Recipient is outside the development email allowlist.');
    }
    const copy = (message.locale === 'en' ? en : uk).AuthEmail;
    const options = {signal: AbortSignal.timeout(8000), redirect: 'error' as const};
    const {data, error} = await resend.emails.send({
      from, to: message.to, subject: copy.subject[message.purpose],
      text: copy.body.replace('{code}', message.code).replace('{minutes}', String(codeLifetimeSeconds / 60))
    }, options).catch(() => {throw new Error('Email delivery is unavailable.');});
    if (error || !data?.id) throw new Error('Email delivery was not accepted.');
  };
}
