import {describe, expect, it} from 'vitest';
import {parseClientEnv, parseServerEnv} from '@/env/schema';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';

const testUrl = 'postgresql://store_test:fixture-password@127.0.0.1:56433/store_fullstack_test?schema=public';
const valid = {DATABASE_URL: testUrl, BETTER_AUTH_URL: 'http://localhost:3000', BETTER_AUTH_SECRET: 'test-only-'.repeat(5)};

describe('configuration boundaries', () => {
  it('runs without real provider credentials and defaults to test email', () => {
    expect(parseServerEnv(valid).EMAIL_PROVIDER).toBe('test');
    expect(process.env.GOOGLE_CLIENT_SECRET).toBeUndefined();
    expect(process.env.RESEND_API_KEY).toBeUndefined();
    expect(process.env.EMAIL_PROVIDER).toBe('test');
  });
  it('rejects partial Google configuration without echoing credentials', () => {
    expect(() => parseServerEnv({...valid, GOOGLE_CLIENT_ID: 'private-client-value'})).toThrow('GOOGLE_CLIENT_SECRET');
    try {parseServerEnv({...valid, BETTER_AUTH_SECRET: 'private-value'});} catch (error) {
      expect(String(error)).toContain('BETTER_AUTH_SECRET');
      expect(String(error)).not.toContain('private-value');
    }
  });
  it('requires an explicit allowlist before selecting real email', () => {
    expect(() => parseServerEnv({...valid, EMAIL_PROVIDER: 'resend'})).toThrow('EMAIL_ALLOWED_RECIPIENTS');
    expect(() => parseServerEnv({...valid, EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 'test-key', EMAIL_FROM: 'test@example.com', EMAIL_ALLOWED_RECIPIENTS: '*'})).toThrow('EMAIL_ALLOWED_RECIPIENTS');
  });
  it('strips server keys from public configuration and validates public URLs', () => {
    expect(parseClientEnv({...valid, NEXT_PUBLIC_APP_URL: 'http://localhost:3000'})).toEqual({NEXT_PUBLIC_APP_URL: 'http://localhost:3000'});
    expect(() => parseClientEnv({NEXT_PUBLIC_APP_URL: 'invalid'})).toThrow('NEXT_PUBLIC_APP_URL');
  });
  it('exposes only the public URL from the client entry and rejects the server entry outside React Server Components', async () => {
    const {clientEnv} = await import('@/env/client');
    expect(clientEnv).toEqual({NEXT_PUBLIC_APP_URL: 'http://localhost:3000'});
    await expect(import('@/env/server')).rejects.toThrow(/Client Component/);
  });
});

describe('isolated test database guard', () => {
  it('accepts only the provisioned test database', () => expect(assertLocalDatabase(testUrl, 'test')).toBe(testUrl));
  it.each([
    undefined,
    'not-a-url',
    testUrl.replace('127.0.0.1', 'database.example.com'),
    testUrl.replace('56433', '56432'),
    testUrl.replace('/store_fullstack_test', '/store_fullstack'),
    testUrl.replace('store_test:', 'store_app:'),
    testUrl.replace('postgresql:', 'https:'),
    testUrl + '&host=database.example.com',
    testUrl + '&options=-csearch_path=private',
    testUrl + '&schema=private',
    testUrl + '#fragment'
  ])('rejects unsafe target %# without revealing its URL', input => {
    expect(() => assertLocalDatabase(input, 'test')).toThrow('Connection values are hidden');
  });
});
