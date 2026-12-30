import {readFileSync} from 'node:fs';
import {describe, expect, it, vi} from 'vitest';
import {checkAnonymous, checkNotices, checkOwner, checkRedirects, checkRouteHeaders, checkTreeLimit} from '../../scripts/verification/http.mjs';
import {previewOrigin, productionOrigin} from '../../src/env/origins';
import {contactEmail, contactHref} from '../../src/lib/store-contact';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import enPages from '../../prisma/fixtures/demo/pages.en.json';
import ukPages from '../../prisma/fixtures/demo/pages.uk.json';
import catalog from '../../prisma/fixtures/demo/catalog.uk.json';

const deploymentId = 'd'.repeat(24);

describe('private Preview smoke checks with synthetic transports', () => {
  it('requires anonymous denial on both hosts, including APIs and private images', async () => {
    const deny = vi.fn(async (url: string) => ({status: url.startsWith(previewOrigin) ? 401 : 403}));
    await checkAnonymous(deploymentId, deny);
    expect(deny).toHaveBeenCalledTimes(16);
    expect(deny).toHaveBeenCalledWith(previewOrigin + '/api/health');
    expect(deny).toHaveBeenCalledWith('https://' + deploymentId + '--example-store.hosting.example.test/hosted-catalog/pulse-arc-detail.jpg');
    for (const status of [200, 302, 404, 503]) {
      await expect(checkAnonymous(deploymentId, async (url: string) => ({
        status: url.endsWith('/api/live') ? status : 403
      }))).rejects.toThrow(/denial/);
    }
    await expect(checkAnonymous('bad.host', deny)).rejects.toThrow(/deploy/);
    expect(deny).toHaveBeenCalledTimes(16);
  });

  const bodies = new Map([
    ['/', '<html lang="en">'], ['/uk', '<html lang="uk">'], ['/robots.txt', 'User-agent: *\nDisallow: /\n'],
    ['/sitemap.xml', '<urlset></urlset>'], ['/api/live', '{"status":"ok"}'], ['/api/health', '{"status":"ok","database":"ready"}']
  ]);
  for (const locale of ['uk', 'en']) {
    const copy = JSON.parse(readFileSync('prisma/fixtures/hosted/catalog.' + locale + '.json', 'utf8'));
    bodies.set('/api/catalog/search?locale=' + locale + '&q=Luna',
      JSON.stringify({products: [{href: '/p/luna-round', name: copy.products['luna-round'].name}]}));
  }
  type Override = {
    body?: string; robots?: string; status?: number;
    cacheControl?: string; cdnCacheControl?: string; netlifyCacheControl?: string;
  };
  const run = (target = '', patch: Override = {}) => checkOwner(async (url: string) => {
    expect(new URL(url).origin).toBe(previewOrigin);
    const path = url.slice(previewOrigin.length);
    const cacheControl = path === '/robots.txt' || path === '/sitemap.xml' ? '' : 'private, no-store';
    return {status: 200, robots: 'noindex, nofollow', body: bodies.get(path), cacheControl, ...(path === target ? patch : {})};
  });

  it('holds on a failed probe or exposure and permits a clean repeat without real requests', async () => {
    await run();
    for (const path of bodies.keys()) {
      await expect(run(path, {body: '{}'})).rejects.toThrow();
      await expect(run(path, {robots: 'noindex'})).rejects.toThrow('Private response');
      await expect(run(path, {status: 302})).rejects.toThrow('Private response');
      if (!['/sitemap.xml', '/robots.txt'].includes(path)) {
        await expect(run(path, {cacheControl: 'private, no-cache'})).rejects.toThrow('cache policy');
      }
    }
    await run();
  });

  it('expects the same minimal probe documents as the independent monitor', async () => {
    await expect(run('/api/live', {body: '{"status":"ok","database":"ready"}'})).rejects.toThrow('Unhealthy');
    await expect(run('/api/health', {body: '{"status":"ok","database":"ready","detail":"fixture"}'}))
      .rejects.toThrow('Unhealthy');
    await run('/api/health', {body: '{"database":"ready","status":"ok"}'});
  });

  it('rejects scoped, conflicting or missing response directives', async () => {
    for (const robots of ['', 'nofollow', 'Googlebot: noindex, nofollow', 'index, noindex, nofollow', 'noindex, nofollow, follow']) {
      await expect(run('/api/health', {robots})).rejects.toThrow('Private response');
    }
    for (const cacheControl of ['', 'x-no-store', 'no-store, Public', 'no-store, s-maxage=30']) {
      await expect(run('/uk', {cacheControl})).rejects.toThrow('cache policy');
    }
    await run('/api/live', {robots: 'NoFollow, noindex, NOINDEX', cacheControl: 'No-Store'});
  });

  it('does not trust browser no-store when an exposed CDN policy permits reuse', async () => {
    for (const header of ['cdnCacheControl', 'netlifyCacheControl']) {
      for (const value of ['max-age=60', 'public, s-maxage=300', 'durable, no-store']) {
        await expect(run('/', {[header]: value})).rejects.toThrow('cache policy');
      }
    }
    await run('/', {cdnCacheControl: 'no-store', netlifyCacheControl: 'private, no-store'});
  });

  it('checks the document language even when the page links to both locales', async () => {
    await expect(run('/', {body: '<html lang="uk"><link hreflang="en">'})).rejects.toThrow('Unexpected language');
    await expect(run('/uk', {body: '<html lang="en"><span lang="uk">'})).rejects.toThrow('Unexpected language');
    await run('/uk', {body: '<!doctype html><html class="dark" lang="uk">'});
  });

  it('requires the exact same-origin redirect with both filters and never follows the response', async () => {
    const query = '?filter=audio&filter=studio&sort=price-asc';
    const category = '/c/' + encodeURIComponent(catalog.categories.electronics.slug);
    const redirects = [
      ['/en/catalog', '/catalog'], ['/uk/cabinet/wishlist', '/uk/wishlist'], [category, '/uk' + category]
    ];
    const probe = async (patch = {}) => {
      const read = vi.fn(async (url: string) => {
        const [from, to] = redirects.find(([path]) => url === previewOrigin + path + query)!;
        return {status: from === '/en/catalog' ? 307 : 308, robots: 'noindex, nofollow',
          location: (from === category ? '' : previewOrigin) + to + query, ...patch};
      });
      await checkRedirects(read);
      expect(read).toHaveBeenCalledTimes(3);
    };
    await probe();
    for (const location of [productionOrigin + '/catalog' + query, '/catalog?filter=studio', undefined]) {
      await expect(probe({location})).rejects.toThrow('Unexpected Preview redirect');
    }
    await expect(probe({status: 200})).rejects.toThrow('Private response');
  });

  it('checks tree throttling and one recovery read without contacting Preview', async () => {
    const ok = {status: 200, robots: 'noindex, nofollow', contentType: 'application/json; charset=utf-8',
      cacheControl: 'no-store', body: '[{"href":"/c/audio"}]'};
    const refusal = {...ok, status: 429, cacheControl: 'private, no-store', retryAfter: '17', body: '{"code":"RATE_LIMITED"}'};
    const run = (patch = {}, at = 31) => {
      let calls = 0;
      const request = vi.fn(async (url: string) => {
        expect(url).toBe(previewOrigin + '/api/catalog/tree?locale=en');
        const response = ++calls === 31 ? refusal : ok;
        return calls === at ? {...response, ...patch} : response;
      });
      const pause = vi.fn(async () => {});
      return {request, pause, result: checkTreeLimit(request, pause)};
    };
    const valid = run();
    await expect(valid.result).resolves.toBe(17);
    expect(valid.request).toHaveBeenCalledTimes(32);
    expect(valid.pause.mock.calls.flat()).toEqual([...Array(30).fill(1000), 17250]);
    for (const patch of [{status: 200}, {status: 503}, {body: '{}'}, {contentType: 'text/html'},
      {cacheControl: 'no-store'}, {netlifyCacheControl: 'public'}, ...[undefined, '0', '61', '2.5', '10s'].map(retryAfter => ({retryAfter}))]) {
      const failed = run(patch);
      await expect(failed.result).rejects.toThrow();
      expect(failed.request).toHaveBeenCalledTimes(31);
    }
    const early = run(refusal, 2);
    await expect(early.result).rejects.toThrow();
    expect(early.request).toHaveBeenCalledTimes(2);
    await expect(run(refusal, 32).result).rejects.toThrow();
    await expect(run({body: '[]'}, 1).result).rejects.toThrow();
  });

  it('checks both sets of public notices and the published font license without contacting support', async () => {
    const license = readFileSync('public/licenses/open-sans.txt', 'utf8');
    const notices = new Map([['/licenses/open-sans.txt', license]]);
    const link = '<a href="' + contactHref + '"><span>' + contactEmail + '</span></a>';
    for (const [prefix, pages, messages] of [['', enPages, en], ['/uk', ukPages, uk]] as const) {
      for (const slug of ['terms', 'cookie-policy', 'privacy-policy'] as const) {
        const {title, sections} = pages[slug];
        const items = sections.map(({anchor, body}) => {
          const contact = anchor === 'contact';
          const storage = slug === 'cookie-policy' && anchor === 'storage';
          const retention = slug === 'privacy-policy' && anchor === 'retention';
          const choices = slug === 'privacy-policy' && anchor === 'choices';
          const copy = contact ? messages.Information.contactGuidance : retention ? messages.Information.retentionGuidance :
            choices ? messages.Information.choicesGuidance : storage ? body + ' ' + messages.Information.motionStorage : body;
          return '<li><h2 id="' + anchor + '"></h2><p>' + copy +
            '</p>' + (contact ? link : '') + '</li>';
        });
        notices.set(prefix + '/' + slug, '<article><h1>' + title + '</h1>' + items.join('') + '</article>');
      }
    }
    const probe = async (target = '', replacement = '') => {
      const read = vi.fn(async (url: string) => {
        expect(url.startsWith(previewOrigin + '/')).toBe(true);
        const path = url.slice(previewOrigin.length);
        const body = path === target ? replacement : notices.get(path);
        return {status: 200, robots: 'noindex, nofollow', body};
      });
      await checkNotices(read);
      expect(read).toHaveBeenCalledTimes(7);
    };
    await probe();
    for (const path of notices.keys()) await expect(probe(path)).rejects.toThrow();
    const privacy = notices.get('/privacy-policy')!;
    await expect(probe('/privacy-policy', privacy.replace(link, '') + link)).rejects.toThrow('support link');
    await expect(probe('/privacy-policy', privacy.replace(en.Information.contactGuidance, 'old'))).rejects.toThrow('notice text');
    for (const [path, copy] of [['/privacy-policy', en], ['/uk/privacy-policy', uk]] as const) {
      await expect(probe(path, notices.get(path)!.replace(copy.Information.choicesGuidance, 'old'))).rejects.toThrow('notice text');
      const stale = notices.get(path)!.replace(copy.Information.retentionGuidance, 'old');
      await expect(probe(path, stale)).rejects.toThrow('notice text');
    }
    const oldCookieNotice = notices.get('/uk/cookie-policy')!.replace(' ' + uk.Information.motionStorage, '');
    await expect(probe('/uk/cookie-policy', oldCookieNotice)).rejects.toThrow('notice text');
    await expect(probe('/uk/terms', notices.get('/terms'))).rejects.toThrow('notice');
  });

  it('checks protected article, listing, account, missing and image headers without reading bodies', async () => {
    const listing = '/catalog?filter=audio&filter=studio&sort=price-asc';
    const docs = ['/faq', '/faq?from=a&from=b', '/faq', listing, '/cabinet', '/p/missing.model'];
    const paths = [...docs, ...docs.map(path => '/uk' + path),
      '/demo-catalog/pulse-arc.jpg', '/hosted-catalog/pulse-arc-detail.jpg', '/favicon.svg'];
    const probe = async (target = -1, patch: Override & {contentType?: string} = {}) => {
      let index = 0;
      await checkRouteHeaders(async (url: string) => {
        const current = index++;
        const path = paths[current];
        expect(url).toBe(previewOrigin + path);
        const contentType = path.endsWith('.jpg') ? 'image/jpeg' :
          path.endsWith('.svg') ? 'image/svg+xml' : 'text/html; charset=utf-8';
        return {
          status: path.endsWith('/missing.model') ? 404 : 200,
          contentType,
          cacheControl: contentType.startsWith('image/') || path.includes('/faq') ? 'public, max-age=60' : 'private, no-store',
          robots: 'noindex, nofollow', ...(current === target ? patch : {})
        };
      });
      expect(index).toBe(paths.length);
    };
    await probe();
    for (const index of paths.keys()) {
      await expect(probe(index, {robots: 'noindex'})).rejects.toThrow('Private response');
    }
    for (const path of [listing, '/uk/cabinet']) {
      await expect(probe(paths.indexOf(path), {cacheControl: 'public, max-age=60'})).rejects.toThrow('cache policy');
    }
    await expect(probe(paths.indexOf('/p/missing.model'), {status: 200})).rejects.toThrow('Private response');
    await expect(probe(paths.indexOf('/demo-catalog/pulse-arc.jpg'), {contentType: 'text/html'})).rejects.toThrow('media type');
    await expect(probe(paths.indexOf('/favicon.svg'), {cacheControl: 'public, immutable'})).rejects.toThrow('immutable');
  });

  it('requires a global crawl ban and a complete empty sitemap', async () => {
    for (const body of ['User-agent: bot\nDisallow: /', 'User-agent: *\nDisallow: /\nAllow: /en', '<!--\nDisallow: /\n-->']) {
      await expect(run('/robots.txt', {body})).rejects.toThrow('Indexing');
    }
    for (const body of ['<urlset>', '<urlset><url/></urlset>', '<urlset><x:loc>/en</x:loc></urlset>', '<!-- <urlset/> -->']) {
      await expect(run('/sitemap.xml', {body})).rejects.toThrow('Indexing');
    }
    await run('/robots.txt', {body: '# Preview\r\nUser-Agent: *\r\nDisallow: / # all\r\n'});
    await run('/sitemap.xml', {
      body: '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n</urlset>\n'
    });
  });
});
