import {z} from 'zod';
import {storefrontTarget} from './origins.ts';

// Syntax only. The operator must verify the sending domain in Resend before enabling delivery.
export function hostedSender(value: string) {
  if (/[\r\n]/.test(value)) return false;
  const address = value.match(/^[^<>,@]+ <([^<>]+)>$/)?.[1] ?? value;
  return z.email().safeParse(address).success && !/(?:@|\.)resend\.dev$|\.invalid$/i.test(address);
}

const optional = z.preprocess(value => value === '' ? undefined : value, z.string().min(1).optional());
const postgresUrl = z.url({protocol: /^postgres(?:ql)?$/});
const webUrl = z.url({protocol: /^https?$/});
const serverSchema = z.object({
  DATABASE_URL: postgresUrl,
  BETTER_AUTH_URL: webUrl,
  BETTER_AUTH_SECRET: z.string().min(32),
  GOOGLE_CLIENT_ID: optional,
  GOOGLE_CLIENT_SECRET: optional,
  RESEND_API_KEY: optional,
  EMAIL_FROM: optional,
  EMAIL_PROVIDER: z.enum(['test', 'resend']).default('test'),
  EMAIL_ALLOWED_RECIPIENTS: z.string().default('')
}).superRefine((env, ctx) => {
  if (Boolean(env.GOOGLE_CLIENT_ID) !== Boolean(env.GOOGLE_CLIENT_SECRET)) {
    ctx.addIssue({code: 'custom', path: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'], message: 'Set both Google credentials or neither.'});
  }
  if (env.EMAIL_PROVIDER === 'resend') {
    for (const key of ['RESEND_API_KEY', 'EMAIL_FROM'] as const) {
      if (!env[key]?.trim()) ctx.addIssue({code: 'custom', path: [key], message: 'Required for Resend.'});
    }
    if (storefrontTarget(env.BETTER_AUTH_URL)) {
      if (!hostedSender(env.EMAIL_FROM ?? '')) {
        ctx.addIssue({code: 'custom', path: ['EMAIL_FROM'], message: 'Use an address on a verified sending domain.'});
      }
      if (env.EMAIL_ALLOWED_RECIPIENTS) {
        ctx.addIssue({code: 'custom', path: ['EMAIL_ALLOWED_RECIPIENTS'], message: 'Local setting only.'});
      }
      return;
    }
    const recipients = env.EMAIL_ALLOWED_RECIPIENTS.split(',').map(value => value.trim()).filter(Boolean);
    if (!recipients.length || recipients.some(value => !z.email().safeParse(value).success)) {
      ctx.addIssue({code: 'custom', path: ['EMAIL_ALLOWED_RECIPIENTS'], message: 'Explicit recipient allowlist required.'});
    }
  }
});

const clientSchema = z.object({NEXT_PUBLIC_APP_URL: webUrl.default('http://localhost:3000')});

function parseSafely<T extends z.ZodType>(schema: T, input: Record<string, string | undefined>, kind: string): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const keys = [...new Set(result.error.issues.flatMap(issue => issue.path.map(String)))];
    throw new Error(`Invalid ${kind} environment. Check: ${keys.join(', ')}. Values are hidden.`);
  }
  return result.data;
}

export const parseServerEnv = (input: Record<string, string | undefined>) => parseSafely(serverSchema, input, 'server');
export const parseClientEnv = (input: Record<string, string | undefined>) => parseSafely(clientSchema, input, 'client');
export type ServerEnv = ReturnType<typeof parseServerEnv>;
