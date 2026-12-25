import {mkdtemp, readdir, readFile, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {parseServerEnv} from '@/env/schema';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';

vi.mock('server-only', () => ({}));
const {createCodeDelivery, removeLocalAuthMessages} = await import('@/server/auth/delivery');
const message = {channel: 'email', to: 'owner@example.com', code: '492851', purpose: 'email-verification', locale: 'en'} as const;
const local = parseServerEnv(process.env);
const resend = parseServerEnv({...process.env, EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 'test-only-key',
  EMAIL_ALLOWED_RECIPIENTS: 'Owner@example.com', EMAIL_FROM: 'Demo <sender@example.com>'});
let folder: string;
let inbox: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'store-auth-'));
  inbox = join(folder, 'inbox');
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(folder, {recursive: true, force: true});
});

describe('authentication delivery boundaries', () => {
  it('writes local email and phone messages to distinct files and replaces a resent code', async () => {
    const http = vi.fn();
    vi.stubGlobal('fetch', http);
    const deliver = createCodeDelivery(local, inbox);
    const sms = {channel: 'sms', to: '+14155550123', code: '370145'} as const;
    await Promise.all([deliver(message), deliver(sms)]);
    await deliver({...message, code: '804296'});
    const files = await readdir(inbox);
    expect(files).toHaveLength(2);
    const deliveries = await Promise.all(files.map(async name => JSON.parse(await readFile(join(inbox, name), 'utf8'))));
    expect(deliveries).toEqual(expect.arrayContaining([expect.objectContaining({...message, code: '804296'}), expect.objectContaining(sms)]));
    expect(new Date(deliveries[0].expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(http).not.toHaveBeenCalled();
    const remote = createCodeDelivery({...local, BETTER_AUTH_URL: 'https://store.example'}, inbox);
    await expect(remote(sms)).rejects.toThrow('loopback');
  });

  it('removes local codes only for the deleted account and allows a retry', async () => {
    const deliver = createCodeDelivery(local, inbox);
    const phone = '+14155550123';
    const other = {...message, to: 'another@example.com'};
    await Promise.all([deliver(message), deliver({channel: 'sms', to: phone, code: '370145'}), deliver(other)]);
    await deliver({...message, to: other.to, purpose: 'newsletter-verification'}, 'first-owner');
    await removeLocalAuthMessages(message.to, phone, inbox, 'first-owner');
    await removeLocalAuthMessages(message.to, phone, inbox, 'first-owner');
    const files = await readdir(inbox);
    expect(files).toHaveLength(1);
    expect(JSON.parse(await readFile(join(inbox, files[0]), 'utf8'))).toMatchObject(other);
  });

  it.skipIf(process.platform === 'win32')('restricts the POSIX inbox and code files to their owner', async () => {
    const deliver = createCodeDelivery(local, inbox);
    await deliver(message);
    await deliver({channel: 'sms', to: '+14155550123', code: '370145'});
    expect((await stat(inbox)).mode & 0o777).toBe(0o700);
    for (const name of await readdir(inbox)) {
      expect((await stat(join(inbox, name))).mode & 0o777).toBe(0o600);
    }
  });

  it('sends translated email through the SDK only to an allowlisted recipient and always keeps SMS local', async () => {
    const http = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({id: 'test-accepted'}));
    vi.stubGlobal('fetch', http);
    const deliver = createCodeDelivery(resend, inbox);
    await expect(deliver({...message, to: 'elsewhere@example.com'})).rejects.toThrow('allowlist');
    await deliver({channel: 'sms', to: '+14155550123', code: '370145'});
    expect(http).not.toHaveBeenCalled();
    for (const locale of ['en', 'uk'] as const) {
      await deliver({...message, locale});
      const sent = new Request(...http.mock.lastCall!);
      const copy = (locale === 'en' ? en : uk).AuthEmail;
      expect(sent.url).toBe('https://api.resend.com/emails');
      expect(await sent.json()).toMatchObject({to: message.to, from: resend.EMAIL_FROM,
        subject: copy.subject[message.purpose], text: copy.body.replace('{code}', message.code).replace('{minutes}', '5')});
    }
    expect(http).toHaveBeenCalledTimes(2);
  });

  it('reports a rejected delivery without disclosing provider error details', async () => {
    vi.stubGlobal('fetch', async () => Response.json({message: 'private upstream detail'}, {status: 403}));
    await expect(createCodeDelivery(resend, inbox)(message)).rejects.toThrow(/^Email delivery was not accepted\.$/);
    await expect(readdir(inbox)).rejects.toMatchObject({code: 'ENOENT'});
  });
});
