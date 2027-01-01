import {describe, expect, it} from 'vitest';
import {readDeployment} from '@/env/deployment';

const build = (input: Record<string, string | undefined>) => readDeployment(input, 'build');

const branch = 'review--example-store.hosting.example.test';
const production = 'shop.example.test';
const preview = {
  NETLIFY: 'true', CONTEXT: 'branch-deploy', BRANCH: 'review', STORE_ENV: 'preview',
  SITE_NAME: 'example-store', URL: 'https://example-store.hosting.example.test', DEPLOY_PRIME_URL: 'https://' + branch,
  BETTER_AUTH_URL: 'https://' + branch, NEXT_PUBLIC_APP_URL: 'https://' + branch,
  DATABASE_URL: 'postgresql://store_runtime:fixture@ep-fixture-preview.us-east-2.aws.neon.tech/store_preview?sslmode=verify-full',
  EMAIL_PROVIDER: 'resend', EMAIL_FROM: 'Demo <sender@auth.example.com>', RESEND_API_KEY: 'fixture-only',
  BETTER_AUTH_SECRET: 'fixture-only-'.repeat(4), GOOGLE_CLIENT_ID: 'fixture-client', GOOGLE_CLIENT_SECRET: 'fixture-secret'
};
const live = {...preview, CONTEXT: 'production', BRANCH: 'main', STORE_ENV: 'production',
  URL: 'https://' + production, DEPLOY_PRIME_URL: 'https://' + production,
  GOOGLE_CLIENT_ID: 'public-fixture-client', GOOGLE_CLIENT_SECRET: 'public-fixture-secret',
  BETTER_AUTH_SECRET: 'public-fixture-only-'.repeat(3),
  DATABASE_URL: preview.DATABASE_URL.replaceAll('preview', 'production'),
  NEXT_PUBLIC_APP_URL: 'https://' + production, BETTER_AUTH_URL: 'https://' + production};

describe('deployment boundaries', () => {
  it('keeps local no-DB builds, isolated tests, and the performance preview independent of NODE_ENV', () => {
    expect(build({})).toBeNull();
    expect(build({NODE_ENV: 'test', BETTER_AUTH_URL: 'http://localhost:3000'})).toBeNull();
    expect(build({NODE_ENV: 'production', BETTER_AUTH_URL: 'http://localhost:3145',
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000'})).toBeNull();
    expect(build({NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:3000'})).toBeNull();
    expect(() => build({NEXT_PUBLIC_APP_URL: preview.NEXT_PUBLIC_APP_URL})).toThrow('NEXT_PUBLIC_APP_URL');
    expect(() => build({BETTER_AUTH_URL: live.BETTER_AUTH_URL})).toThrow('BETTER_AUTH_URL');
  });

  it('does not prerender local pages against remote databases or overridden connection targets', () => {
    const local = 'postgresql://example:fixture@127.0.0.1:56433/store_e2e_sample?schema=public';
    expect(build({DATABASE_URL: local})).toBeNull();
    for (const DATABASE_URL of [preview.DATABASE_URL, live.DATABASE_URL, local + '&host=db.example.test', 'bad-url']) {
      expect(() => build({DATABASE_URL})).toThrow('DATABASE_URL');
    }
  });

  it.each([preview, live])('binds the $STORE_ENV origin to the platform and returns only routing data', input => {
    expect(readDeployment(input, 'build')).toEqual({stage: input.STORE_ENV, origin: input.BETTER_AUTH_URL,
      aliasHost: input.STORE_ENV === 'production' ? 'example-store.hosting.example.test' : undefined});
  });

  it.each([preview, live])('validates the $STORE_ENV function without build-only metadata', input => {
    const runtime = {...input, NETLIFY: undefined, BRANCH: undefined, CONTEXT: undefined, DEPLOY_PRIME_URL: undefined};
    expect(readDeployment(runtime, 'runtime', input.NEXT_PUBLIC_APP_URL)?.stage).toBe(input.STORE_ENV);
    expect(() => build(runtime)).toThrow('NETLIFY');
    expect(() => readDeployment({...runtime, STORE_ENV: undefined}, 'runtime')).toThrow('STORE_ENV');
    expect(() => readDeployment({...runtime, CONTEXT: 'deploy-preview'}, 'runtime')).toThrow('CONTEXT');
  });

  it('keeps the branch origin separate when the production domain is attached', () => {
    expect(build({...preview, URL: live.URL})?.origin).toBe(preview.NEXT_PUBLIC_APP_URL);
    expect(() => build({...preview, BETTER_AUTH_URL: live.URL, NEXT_PUBLIC_APP_URL: live.URL})).toThrow('STORE_ENV');
    expect(() => build({...live, BRANCH: 'review'})).toThrow('BRANCH');
    expect(() => build({...live, STORE_ENV: 'preview'})).toThrow('STORE_ENV');
  });

  it.each(['build', 'runtime'] as const)('uses the exact Production site URL at %s regardless of deploy metadata', phase => {
    const permalink = 'https://' + 'a'.repeat(24) + '--example-store.hosting.example.test';
    for (const DEPLOY_PRIME_URL of [undefined, permalink]) {
      expect(readDeployment({...live, DEPLOY_PRIME_URL}, phase)?.origin).toBe(live.URL);
    }
    for (const URL of [undefined, preview.NEXT_PUBLIC_APP_URL, permalink, live.URL + '/', 'http://' + production]) {
      expect(() => readDeployment({...live, URL}, phase)).toThrow('Check URL.');
    }
    expect(() => readDeployment({...preview, URL: live.URL, DEPLOY_PRIME_URL: permalink}, phase)).toThrow('DEPLOY_PRIME_URL');
  });

  it('requires the original public build and the running credentials to agree', () => {
    expect(() => readDeployment(live, 'runtime', preview.NEXT_PUBLIC_APP_URL)).toThrow('NEXT_PUBLIC_APP_URL');
    expect(() => readDeployment(preview, 'runtime', live.NEXT_PUBLIC_APP_URL)).toThrow('NEXT_PUBLIC_APP_URL');
    expect(() => build({...live, URL: preview.URL})).toThrow('URL');
    expect(() => build({...live, BETTER_AUTH_URL: preview.BETTER_AUTH_URL})).toThrow('BETTER_AUTH_URL');
  });

  it.each([
    'NETLIFY', 'SITE_NAME', 'URL', 'CONTEXT', 'BRANCH', 'DEPLOY_PRIME_URL', 'STORE_ENV',
    'NEXT_PUBLIC_APP_URL', 'BETTER_AUTH_URL', 'DATABASE_URL', 'BETTER_AUTH_SECRET', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET',
    'EMAIL_PROVIDER', 'EMAIL_FROM', 'RESEND_API_KEY'
  ])('fails closed when hosted %s is missing', key => {
    expect(() => build({...preview, [key]: undefined})).toThrow(key);
  });

  it.each([
    {CONTEXT: 'production'}, {CONTEXT: 'deploy-preview'}, {STORE_ENV: 'production'}, {NETLIFY: 'false'},
    {SITE_NAME: 'legacy'}, {BRANCH: 'main'}, {URL: 'https://unrelated.example.test'},
    {DEPLOY_PRIME_URL: live.URL}, {DEPLOY_PRIME_URL: 'https://temporary--example-store.hosting.example.test'},
    {DIRECT_URL: 'fixture'}, {PGPORT: '5433'}, {MIGRATION_DATABASE_URL: 'fixture'}, {PGOPTIONS: 'fixture'},
    {TEST_DATABASE_URL: 'fixture'}, {POSTGRES_PASSWORD: 'fixture'}, {TEST_POSTGRES_PASSWORD: 'fixture'},
    {NODE_TLS_REJECT_UNAUTHORIZED: '0'}, {EMAIL_PROVIDER: 'test'}, {RESEND_DEBUG: 'true'}, {RESEND_BASE_URL: 'https://example.test'},
    {RESEND_API_KEY: ' '}, {EMAIL_ALLOWED_RECIPIENTS: 'fixture@example.test'}, {EMAIL_FROM: 'Demo <test@resend.dev>'},
    {EMAIL_FROM: 'test@demo.store.invalid'}, {EMAIL_FROM: 'bad-address'}, {EMAIL_FROM: 'a@example.com\nb@example.com'}
  ])('rejects inconsistent target and local settings %#', patch => {
    expect(() => build({...preview, ...patch})).toThrow('Values are hidden');
  });

  it.each([
    'http://' + branch, 'https://localhost', 'https://127.0.0.1', 'https://unknown.example.test',
    preview.URL, 'https://fixture@' + branch, 'https://' + branch + ':444',
    ...['/', '/en', '?x=1', '#part', ' '].map(suffix => preview.NEXT_PUBLIC_APP_URL + suffix)
  ])('rejects even matching URLs outside the approved HTTPS origin %#', origin => {
    expect(() => build({...preview, BETTER_AUTH_URL: origin, NEXT_PUBLIC_APP_URL: origin})).toThrow('NEXT_PUBLIC_APP_URL');
  });

  it('accepts direct Ohio endpoints with a cell ID and the reviewed TLS parameters', () => {
    const url = preview.DATABASE_URL.replace('.us-east-2.', '.c-2.us-east-2.') + '&schema=public&channel_binding=require';
    expect(build({...preview, DATABASE_URL: url})?.stage).toBe('preview');
    expect(() => build({...live, DATABASE_URL: url})).toThrow('DATABASE_URL');
  });

  it.each([
    'bad-url', 'postgresql://example:fixture@localhost/preview?sslmode=verify-full',
    'postgresql://example:fixture@127.0.0.1/preview?sslmode=verify-full',
    'postgresql://example:fixture@db.example.test/preview',
    live.DATABASE_URL, preview.DATABASE_URL.replace('store_runtime', 'store_migrator'),
    preview.DATABASE_URL.replace('store_runtime', 'neondb_owner'), preview.DATABASE_URL.replace('us-east-2', 'us-east-1'),
    preview.DATABASE_URL.replace('.us-east-2.', '-pooler.us-east-2.'),
    preview.DATABASE_URL.replace('.tech/', '.tech.example/'), preview.DATABASE_URL.replace('.tech/', '.tech:5433/'),
    preview.DATABASE_URL + '&sslrootcert=other', preview.DATABASE_URL + '&channel_binding=disable',
    preview.DATABASE_URL.replace('verify-full', 'disable'), preview.DATABASE_URL + '&sslmode=disable',
    preview.DATABASE_URL + '&host=localhost', preview.DATABASE_URL + '&options=fixture'
  ])('rejects invalid or ambiguous database settings without sharing connection details %#', DATABASE_URL => {
    const check = () => build({...preview, DATABASE_URL});
    expect(check).toThrow('DATABASE_URL');
    expect(check).not.toThrow(/example|fixture|postgresql|bad-url/);
  });
});
