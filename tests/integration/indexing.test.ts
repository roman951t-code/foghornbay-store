import {NextRequest} from 'next/server';
import {unstable_doesMiddlewareMatch} from 'next/experimental/testing/server';
import {afterEach, expect, it, vi} from 'vitest';
import {defaultHost, previewOrigin, productionOrigin} from '@/env/origins';
import {articles} from '../../scripts/verification/artifact.mjs';

vi.mock('server-only', () => ({}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function site(origin: string) {
  vi.stubEnv('NEXT_PUBLIC_APP_URL', origin);
  const {default: route, config} = await import('@/proxy');
  const {publicMetadata} = await import('@/lib/store-seo');
  const {default: robots} = await import('@/app/robots');
  const {getStoreSitemap} = await import('@/server/content/sitemap');
  const respond = (path: string) => {
    expect(unstable_doesMiddlewareMatch({config, url: origin + path})).toBe(true);
    return route(new NextRequest(origin + path));
  };
  return {route, respond, robots, getStoreSitemap, publicMetadata};
}

const copy = {title: 'Demo', description: 'Store guide'};
const presentation = ['/', '/uk', '/demo', '/uk/faq', '/terms'];
const excluded = ['/catalog', '/c/audio', '/uk/p/a.b?sku=one', '/uk/catalog?q=a&q=b',
  '/uk/demo?from=store', '/?sort=price', '/faq?x=1&x=2', '/new-page', '/cart', '/uk/cabinet', '/api/health'];

it('matches every sitemap entry to its final URL, language pair and query exclusion', async () => {
  const {respond, getStoreSitemap, publicMetadata} = await site(productionOrigin);
  // Use the release inventory independently of the storefront's list of information pages.
  const contentPageTranslation = {findMany: async () => articles.map(pageSlug => ({pageSlug, title: pageSlug}))};
  const $transaction = vi.fn().mockImplementation(read => read({contentPageTranslation}));
  const entries = await getStoreSitemap({$transaction});
  const locations = new Map(entries.map(entry => [entry.url, entry.alternates?.languages]));
  expect(entries).toHaveLength(22);
  expect(locations.size).toBe(entries.length);
  for (const path of ['/', '/demo', ...articles.map(slug => '/' + slug)]) {
    const languages = {en: productionOrigin + path, uk: productionOrigin + '/uk' + (path === '/' ? '' : path)};
    for (const locale of ['en', 'uk'] as const) {
      const canonical = languages[locale];
      expect(locations.get(canonical)).toEqual(languages);
      expect(publicMetadata(locale, path, copy)).toMatchObject({
        alternates: {canonical, languages}, openGraph: {url: canonical}, robots: null
      });
      const pathname = new URL(canonical).pathname;
      const clean = respond(pathname);
      expect(clean.headers.has('location')).toBe(false);
      expect(clean.headers.has('x-robots-tag')).toBe(false);
      expect(respond(pathname + '?from=a&from=b').headers.get('x-robots-tag')).toBe('noindex, follow');
    }
  }
});

it('uses only the configured production origin and allows clean presentation routes', async () => {
  const {route, respond, robots, publicMetadata} = await site(productionOrigin);
  expect(robots().sitemap).toBe(productionOrigin + '/sitemap.xml');
  expect(robots().rules).toMatchObject({disallow: expect.arrayContaining(['/cart', '/uk/cart', '/cabinet', '/uk/cabinet'])});
  for (const path of [...presentation, '/robots.txt', '/sitemap.xml']) {
    expect(respond(path).headers.has('X-Robots-Tag')).toBe(false);
  }
  for (const path of excluded) expect(respond(path).headers.get('X-Robots-Tag')).toMatch(/^noindex,/);
  for (const path of ['/robots.txt', '/sitemap.xml']) {
    const alias = route(new NextRequest('https://' + defaultHost + path));
    expect(alias.status).toBe(308);
    expect(alias.headers.get('location')).toBe(productionOrigin + path);
  }
  const canonical = productionOrigin + '/faq';
  const meta = publicMetadata('en', '/faq', copy);
  expect(meta).toMatchObject({robots: null, alternates: {
    canonical, languages: {en: canonical, uk: productionOrigin + '/uk/faq'}},
    openGraph: {url: canonical, locale: 'en_US', images: [{url: productionOrigin + '/brand/foghornbay-share.png',
      width: 640, height: 640, type: 'image/png', alt: 'FOGHORNBAY'}]}});
  expect(publicMetadata('en', '/faq', {...copy, alternate: null}).alternates.languages).toEqual({en: canonical});
  expect(publicMetadata('uk', '/', {...copy, hasQuery: true}).robots).toEqual({index: false, follow: true});
  for (const path of ['/catalog', '/future-page', '/constructor', '/terms/extra']) {
    expect(publicMetadata('uk', path, copy).robots).toEqual({index: false, follow: true});
  }
});

it('does not advertise Preview, even when the request has already passed provider access control', async () => {
  const {respond, robots, getStoreSitemap, publicMetadata} = await site(previewOrigin);
  for (const path of [...presentation, ...excluded, '/robots.txt', '/sitemap.xml']) {
    expect(respond(path).headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
  }
  expect(robots()).toEqual({rules: {userAgent: '*', disallow: '/'}});
  const $transaction = vi.fn();
  expect(await getStoreSitemap({$transaction})).toEqual([]);
  expect($transaction).not.toHaveBeenCalled();
  for (const path of ['/', '/demo', ...articles.map(slug => '/' + slug), '/catalog']) {
    const languages = {en: previewOrigin + path, uk: previewOrigin + '/uk' + (path === '/' ? '' : path)};
    for (const locale of ['en', 'uk'] as const) {
      const canonical = languages[locale];
      const pathname = new URL(canonical).pathname;
      for (const suffix of ['', '?from=a&from=b']) {
        expect(respond(pathname + suffix).headers.get('x-robots-tag')).toBe('noindex, nofollow');
        expect(publicMetadata(locale, path, {...copy, hasQuery: !!suffix})).toMatchObject({
          alternates: {canonical, languages}, robots: {index: false, follow: false}, openGraph: {url: canonical}
        });
      }
    }
  }
});
