import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {previewOrigin, productionOrigin} from '@/env/origins';
import {parseServerEnv} from '@/env/schema';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';

vi.mock('server-only', () => ({}));
const {createHostedEmailDelivery, createLocalEmailDelivery} = await import('@/server/auth/hosted-email');
const env = parseServerEnv({...process.env, BETTER_AUTH_URL: previewOrigin,
  EMAIL_PROVIDER: 'resend', EMAIL_FROM: 'Demo <sender@auth.example.org>', RESEND_API_KEY: 'fixture-only'});
const message = {channel: 'email', to: 'shopper@example.com', code: '012345', purpose: 'sign-in', locale: 'en'} as const;
const http = vi.fn<typeof fetch>();

beforeEach(() => {
  http.mockReset().mockImplementation(async () => Response.json({id: 'accepted'}));
  vi.stubGlobal('fetch', http);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('hosted transactional delivery', () => {
  it.each([previewOrigin, productionOrigin])('sends localized codes only to the Resend API from %s', async origin => {
    const send = createHostedEmailDelivery({...env, BETTER_AUTH_URL: origin});
    for (const locale of ['en', 'uk'] as const) {
      const copy = (locale === 'en' ? en : uk).AuthEmail;
      for (const purpose of ['sign-in', 'email-verification', 'forget-password'] as const) {
        await send({...message, locale, purpose});
        const request = new Request(...http.mock.lastCall!);
        expect(request.url).toBe('https://api.resend.com/emails');
        expect(request.method).toBe('POST');
        expect(request.redirect).toBe('error');
        expect(http.mock.lastCall![1]?.signal).toBeInstanceOf(AbortSignal);
        expect(await request.json()).toMatchObject({to: message.to, from: env.EMAIL_FROM, subject: copy.subject[purpose],
          text: copy.body.replace('{code}', message.code).replace('{minutes}', '5')});
      }
    }
    expect(http).toHaveBeenCalledTimes(6);
  });

  it('separates local allowlists, test adapters, demo addresses and mobile numbers', async () => {
    for (const patch of [{BETTER_AUTH_URL: 'http://localhost:3000'}, {EMAIL_FROM: 'shop@resend.dev'},
      {EMAIL_ALLOWED_RECIPIENTS: 'shopper@example.com'}, {RESEND_API_KEY: ''}, {EMAIL_PROVIDER: 'test' as const}]) {
      expect(() => createHostedEmailDelivery({...env, ...patch})).toThrow();
    }
    expect(() => createLocalEmailDelivery(env)).toThrow();
    const send = createHostedEmailDelivery(env);
    for (const to of ['shopper@phone.store.invalid', 'identity@demo.store.invalid', 'invalid']) {
      await expect(send({...message, to})).rejects.toThrow();
    }
    await expect(send({channel: 'sms', to: '+12025550123', code: '012345'})).rejects.toThrow();
    vi.stubEnv('RESEND_DEBUG', 'true');
    expect(() => createHostedEmailDelivery(env)).toThrow();
    expect(http).not.toHaveBeenCalled();
  });

  it('fails without exposing provider details or retrying on a different transport', async () => {
    http.mockResolvedValueOnce(Response.json({message: 'private detail'}, {status: 429}))
      .mockRejectedValueOnce(new Error('private detail')).mockResolvedValueOnce(Response.json({}));
    const send = createHostedEmailDelivery(env);
    for (let i = 0; i < 3; i++) await expect(send(message)).rejects.toThrow(/^Email delivery (was not accepted|is unavailable)\.$/);
    expect(http).toHaveBeenCalledTimes(3);
  });
});
