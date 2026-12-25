import {afterEach, describe, expect, it, vi} from 'vitest';
import {createElement, type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {NextIntlClientProvider} from 'next-intl';
import {AccountControl} from '@/components/auth/account-control';
import {ToastProvider} from '@/components/ui/toast';
import {AuthRequestError, authErrorKey, authRequest, authReturnUrls, googleErrorReturn, googleSignInDestination, sessionFromResponse} from '@/lib/auth';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';

const session = vi.hoisted(() => ({
  session: {status: 'guest'}, checking: false, features: {google: true, hosted: true, localEmail: false}
}));
vi.mock('@/components/auth/session-provider', () => ({useStoreSession: () => session}));
// Render the contents of the otherwise closed portal without a browser.
vi.mock('@/components/ui/dialog', () => {
  const childrenOnly = ({children}: {children: ReactNode}) => children;
  return {Dialog: childrenOnly, DialogTrigger: childrenOnly, DialogContent: childrenOnly, DialogClose: childrenOnly};
});

afterEach(() => vi.unstubAllGlobals());

describe('storefront authentication boundary', () => {
  it.each(['en', 'uk'])('offers Google, email, password, recovery and phone in both environments in %s', locale => {
    const messages = locale === 'uk' ? uk : en;
    const render = (hosted: boolean) => {
      session.features.hosted = hosted;
      const account = createElement(AccountControl, {checkout: true});
      const children = createElement(ToastProvider, {children: account});
      return renderToStaticMarkup(createElement(NextIntlClientProvider, {locale, messages, timeZone: 'Europe/Kyiv', children}));
    };
    const hosted = render(true);
    const local = render(false);
    expect(hosted).toContain(messages.Auth.google);
    expect(hosted).toContain('name="password"');
    const {google, emailCode, forgotPassword, phone, register} = messages.Auth;
    expect(local).toContain(google);
    for (const label of [emailCode, forgotPassword, phone, register]) {
      expect(hosted).toContain(label);
      expect(local).toContain(label);
    }
  });

  it('passes only the display identity and expiry into the storefront', () => {
    const expiresAt = new Date('2030-01-01T00:00:00Z');
    expect(sessionFromResponse({user: {id: 'shopper', name: 'Reader', email: 'private@example.com'}, session: {expiresAt, token: 'private-token'}}))
      .toEqual({status: 'authenticated', user: {id: 'shopper', name: 'Reader'}, expiresAt: expiresAt.toISOString()});
    expect(sessionFromResponse(null)).toEqual({status: 'guest'});
  });

  it('never interprets a broken session response as a guest', () => {
    for (const value of [undefined, {}, {message: 'failure'}, {user: {id: 'user', name: 'Reader'}, session: {expiresAt: 'invalid'}}]) {
      expect(() => sessionFromResponse(value)).toThrow('Invalid session response.');
    }
  });

  it.each(['/en/catalog?filter=audio&filter=studio#products', '/c/audio?sort=price#top'])('keeps the opening path, locale, repeated queries and fragment for %s', path => {
    const result = authReturnUrls('https://store.example' + path);
    expect(result.callbackURL).toBe(path);
    const error = new URL(result.errorCallbackURL, 'https://store.example');
    expect(error.searchParams.get('authError')).toBe('1');
    error.searchParams.delete('authError');
    expect(error.pathname + error.search + error.hash).toBe(path);
    expect(result.callbackURL.startsWith('/')).toBe(true);
  });

  it('removes Google callback errors while preserving the localized return path for a retry', () => {
    const href = 'https://store.example/en/checkout?sku=a&sku=b&authError=1&error=access_denied&error_description=private#delivery';
    expect(googleErrorReturn(href)).toEqual({path: '/en/checkout?sku=a&sku=b#delivery', cancelled: true});
    expect(googleErrorReturn('https://store.example/?authError=1&error=state_mismatch')).toEqual({path: '/', cancelled: false});
    expect(googleErrorReturn('https://store.example/en/catalog?error=unrelated')).toBeNull();
  });

  it('only follows Google sign-in responses on the expected secure origin', () => {
    const url = 'https://accounts.google.com/o/oauth2/v2/auth?scope=email';
    expect(googleSignInDestination({url})).toBe(url);
    for (const value of [null, {}, {url: 42}, {url: 'https://accounts.google.com.example/'},
      {url: 'https://accounts.google.com@store.example/'}, {url: 'http://accounts.google.com/'}]) {
      expect(() => googleSignInDestination(value)).toThrow('UNAVAILABLE');
    }
  });

  it('sends credentials only to the store auth handler and localizes email delivery', async () => {
    const fetch = vi.fn(async () => Response.json({status: true}));
    vi.stubGlobal('fetch', fetch);
    await authRequest('/email-otp/request-password-reset', 'en', {email: 'fixture@example.com'});
    expect(fetch).toHaveBeenCalledWith('/api/auth/email-otp/request-password-reset', expect.objectContaining({
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: {'content-type': 'application/json', 'x-store-locale': 'en'}, body: JSON.stringify({email: 'fixture@example.com'})
    }));
  });

  it('honors the server retry delay without showing its error text', async () => {
    vi.stubGlobal('fetch', async () => Response.json({message: 'private provider detail'}, {status: 429, headers: {'x-retry-after': '47'}}));
    try {
      await authRequest('/phone-number/send-otp', 'uk', {phoneNumber: '+380501230002'});
      throw new Error('Expected a rate limit.');
    } catch (error) {
      expect(error).toBeInstanceOf(AuthRequestError);
      expect(error).toMatchObject({code: 'RATE_LIMITED', retryAfter: 47});
      expect(authErrorKey(error)).toBe('rateLimited');
      expect(String(error)).not.toContain('private provider detail');
    }
  });

  it('offers recovery after offline requests, provider failure, expired codes and exhausted attempts', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('connection detail'); });
    await expect(authRequest('/get-session', 'uk')).rejects.toMatchObject({code: 'NETWORK'});
    vi.stubGlobal('fetch', async () => new Response('<html>private failure</html>', {status: 502}));
    await expect(authRequest('/get-session', 'en')).rejects.toMatchObject({code: 'UNAVAILABLE'});
    vi.stubGlobal('fetch', async () => new Response('<html>temporarily unavailable</html>'));
    await expect(authRequest('/get-session', 'en')).rejects.toMatchObject({code: 'UNAVAILABLE'});
    expect(authErrorKey(new AuthRequestError('OTP_EXPIRED'))).toBe('expired');
    expect(authErrorKey(new AuthRequestError('TOO_MANY_ATTEMPTS'))).toBe('attempts');
    expect(authErrorKey(new AuthRequestError('EMAIL_NOT_VERIFIED'))).toBe('emailNotVerified');
    for (const key of ['unknown-provider-error', 'constructor', 'toString', '__proto__']) {
      expect(authErrorKey(new AuthRequestError(key))).toBe('unavailable');
    }
  });
});
