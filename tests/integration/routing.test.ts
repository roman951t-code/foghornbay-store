import {NextRequest} from 'next/server';
import {unstable_doesMiddlewareMatch} from 'next/experimental/testing/server';
import {expect, it} from 'vitest';
import {storefrontTarget} from '@/env/origins';
import routeLocale, {checkStoreOrigin, config} from '@/proxy';

const origin = 'http://localhost:3000';

it('checks API hosts without locale routing and keeps dotted catalog paths distinct from assets', () => {
  for (const prefix of ['', '/uk', '/en']) {
    for (const path of ['/c/audio/hi.fi', '/p/missing.model']) {
      expect(unstable_doesMiddlewareMatch({config, url: origin + prefix + path})).toBe(true);
    }
  }
  for (const path of ['/local-catalog/example.jpg', '/api/health', '/api/catalog/tree', '/api/auth/callback/google', '/api/checkout']) {
    expect(unstable_doesMiddlewareMatch({config, url: origin + path})).toBe(true);
    const response = routeLocale(new NextRequest(origin + path));
    expect(response.headers.get('x-middleware-next')).toBe('1');
    expect(response.headers.has('location')).toBe(false);
    expect(response.headers.has('x-middleware-rewrite')).toBe(false);
  }
  for (const path of ['/_next/static/chunk.js', '/demo-catalog/radio.jpg']) {
    expect(unstable_doesMiddlewareMatch({config, url: origin + path})).toBe(false);
  }
});

it('serves English at the root and Ukrainian at /uk regardless of browser language', () => {
  const root = routeLocale(new NextRequest(origin, {headers: {'accept-language': 'uk', cookie: 'NEXT_LOCALE=uk'}}));
  expect(root.headers.get('location')).toBeNull();
  expect(new URL(root.headers.get('x-middleware-rewrite')!).pathname).toBe('/en');

  const ukrainian = routeLocale(new NextRequest(origin + '/uk', {headers: {'accept-language': 'en'}}));
  expect(ukrainian.headers.get('location')).toBeNull();
  expect(ukrainian.headers.get('x-middleware-next')).toBe('1');
  expect(ukrainian.headers.get('x-middleware-request-x-next-intl-locale')).toBe('uk');
});

it.each([['/en', '/'], ['/en/p/arco-studio', '/p/arco-studio'],
  ['/c/%D1%82%D0%B5%D1%81%D1%82', '/uk/c/%D1%82%D0%B5%D1%81%D1%82']])('canonicalizes %s with repeated query parameters', (legacy, canonical) => {
  const search = '?filter=audio&filter=studio&sort=price';
  const response = routeLocale(new NextRequest(origin + legacy + search));
  expect([307, 308]).toContain(response.status);
  const location = new URL(response.headers.get('location')!);
  expect(location.pathname).toBe(canonical);
  expect(location.search).toBe(search);
});

it('redirects the inventoried wishlist in each locale and leaves unknown legacy entities to the 404 route', () => {
  for (const [prefix, canonical] of [['', ''], ['/uk', '/uk'], ['/en', '']]) {
    const response = routeLocale(new NextRequest(origin + prefix + '/cabinet/wishlist?from=menu'));
    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe(origin + canonical + '/wishlist?from=menu');
  }
  for (const path of ['/products/tablets/old-model', '/uk/cabinet/wishlist/missing']) {
    expect(routeLocale(new NextRequest(origin + path)).headers.has('location')).toBe(false);
  }
});

it('uses one fresh nonce per dynamic document and a stable policy for both static locales', () => {
  const respond = (path: string) => routeLocale(new NextRequest(origin + path));
  for (const path of ['/', '/uk/catalog', '/p/zero-stock', '/uk/cabinet/orders', '/cart']) {
    const first = respond(path);
    const policy = first.headers.get('Content-Security-Policy')!;
    const nonce = first.headers.get('x-middleware-request-x-store-nonce');
    expect(nonce).toBeTruthy();
    expect(policy).toContain("'nonce-" + nonce + "'");
    expect(first.headers.get('x-middleware-request-content-security-policy')).toBe(policy);
    expect(first.headers.get('Cache-Control')).toContain('no-store');
    expect(respond(path).headers.get('Content-Security-Policy')).not.toBe(policy);
    expect(first.headers.has('Link')).toBe(false);
  }
  const article = respond('/faq');
  expect(article.headers.get('Content-Security-Policy')).toBe(respond('/uk/faq').headers.get('Content-Security-Policy'));
  expect(respond('/uk/unknown-article').headers.get('Content-Security-Policy')).toBe(article.headers.get('Content-Security-Policy'));
  expect(article.headers.get('Content-Security-Policy')).not.toContain("'nonce-");
  expect(article.headers.has('x-middleware-request-x-store-nonce')).toBe(false);
  expect(routeLocale(new NextRequest(origin + '/faq', {method: 'POST'})).headers.get('Cache-Control')).toContain('no-store');
});

const preview = storefrontTarget('https://review--example-store.hosting.example.test')!;
const production = storefrontTarget('https://shop.example.test')!;

it.each(['/', '/en', '/uk/p/arco-studio', '/en/c/audio/hi.fi', '/c/%D1%82%D0%B5%D1%81%D1%82'])(
  'redirects a hosted read of %s without losing locale, encoding or repeated filters', path => {
    const suffix = path + '?filter=audio&filter=studio&term=a%2Bb%20c';
    for (const [start, target] of [
      [preview.origin.replace('https:', 'http:'), preview],
      ['https://example-store.hosting.example.test', production],
      [production.origin.replace('https:', 'http:'), production]
    ] as const) {
      for (const method of ['GET', 'HEAD']) {
        const req = new NextRequest(start + suffix, {method, headers: {'x-forwarded-host': 'other.example.test'}});
        const response = checkStoreOrigin(req, target)!;
        expect(response.status).toBe(308);
        expect(response.headers.get('location')).toBe(target.origin + suffix);
        expect(response.headers.get('cache-control')).toContain('no-store');
      }
    }
    expect(checkStoreOrigin(new NextRequest(preview.origin + suffix), preview)).toBeUndefined();
  });

it('does not forward credentials, cross-environment requests or writes to a different origin', () => {
  const alias = 'https://example-store.hosting.example.test';
  for (const request of [
    new NextRequest('https://shop.example.test/en/cart'),
    new NextRequest('https://other.example.test/en', {headers: {'x-forwarded-host': 'review--example-store.hosting.example.test'}}),
    new NextRequest(preview.origin, {headers: {host: 'other.example.test'}}),
    new NextRequest(alias + '/api/auth/callback/google?code=fixture'),
    new NextRequest(alias + '/api/health'),
    new NextRequest(alias + '/api/checkout', {method: 'POST'}),
    new NextRequest(alias + '/checkout', {method: 'POST'})
  ]) {
    const response = checkStoreOrigin(request, preview)!;
    expect(response.status).toBe(421);
    expect(response.headers.has('location')).toBe(false);
    expect(response.headers.get('cache-control')).toContain('no-store');
  }
  for (const request of [new NextRequest(alias + '/api/auth/callback/google?code=fixture'),
    new NextRequest(alias + '/checkout', {method: 'POST'}), new NextRequest(preview.origin)]) {
    expect(checkStoreOrigin(request, production)?.status).toBe(421);
  }
  expect(checkStoreOrigin(new NextRequest(preview.origin + '/api/checkout', {method: 'POST'}), preview)).toBeUndefined();
});
