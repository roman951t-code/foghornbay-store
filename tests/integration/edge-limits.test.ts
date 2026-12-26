import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {URLPattern} from 'node:url';
import {describe, expect, it} from 'vitest';
import * as catalog from '../../netlify/edge-functions/limit-catalog';
import * as auth from '../../netlify/edge-functions/limit-sign-in';
import {checkRateLimits} from '../../scripts/check-rate-limits.mjs';

describe('Netlify admission before Next.js', () => {
  const rules = [catalog, auth].map(edge => new URLPattern({pathname: edge.config.path}));
  const match = (pathname: string) => rules.map(rule => rule.test({pathname}));

  it('accepts both rules with their per-minute IP and domain budgets', () => {
    checkRateLimits(process.cwd());
  });

  it('shares one catalog rule and a separate sign-in and verification rule', () => {
    for (const path of ['/api/catalog/search', '/api/catalog/tree']) {
      expect(match(path), path).toEqual([true, false]);
    }
    for (const path of ['sign-in/email', 'sign-in/email-otp', 'sign-in/social', 'sign-up/email',
      'email-otp/send-verification-otp', 'email-otp/verify-email', 'email-otp/request-password-reset',
      'email-otp/reset-password', 'demo/request-code', 'demo/confirm-code', 'demo/confirm-email',
      'demo/resend-email', 'profile/request-email', 'profile/request-phone', 'profile/confirm-contact']) {
      expect(match('/api/auth/' + path), path).toEqual([false, true]);
    }
    expect(catalog.default()).toBeUndefined();
    expect(auth.default()).toBeUndefined();
  });

  it('leaves unrelated routes, callbacks and sign-out outside the two rules', () => {
    for (const path of ['/api/auth/callback/google', '/api/auth/sign-out', '/api/auth/get-session',
      '/api/auth/account-sessions', '/api/auth/end-account-session', '/api/auth/delete-store-account',
      '/api/account/home', '/api/checkout', '/api/checkout/quote', '/api/health', '/api/live',
      '/api/catalog/search-more', '/api/auth/sign-up/email-other', '/catalog']) {
      expect(match(path), path).toEqual([false, false]);
    }
  });

  it.each([
    ['netlify/edge-functions/extra.ts', 'export const config = {rateLimit: {windowLimit: 10}}'],
    ['netlify/functions/extra/index.mjs', 'export const config = {rateLimit: {windowLimit: 10}}'],
    ['netlify.toml', '[[redirects]]\n[redirects.rate_limit]\nwindow_limit = 10']
  ])('rejects a third rule in %s', (file, source) => {
    const root = mkdtempSync(join(tmpdir(), 'netlify-limits-'));
    try {
      const target = join(root, file);
      mkdirSync(dirname(target), {recursive: true});
      writeFileSync(target, source);
      expect(() => checkRateLimits(root)).toThrow('Netlify Free allows two rules');
    } finally {
      rmSync(root, {recursive: true, force: true});
    }
  });
});
