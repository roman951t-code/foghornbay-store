// Inject a transport so the HTTP contracts can run against in-memory responses.
import {readFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {contactEmail, contactHref} from '../../src/lib/store-contact.ts';
import {probeReady, probes} from '../operations/alerts.ts';
import {readJson} from './inputs.mjs';

const origin = 'https://review--example-store.hosting.example.test';
const images = ['/demo-catalog/pulse-arc.jpg', '/hosted-catalog/pulse-arc-detail.jpg'];
const paths = ['/', '/uk', '/api/live', '/api/health', '/robots.txt', '/sitemap.xml', ...images];

export async function checkAnonymous(deploy, request) {
  if (!/^[a-f0-9]{24}$/.test(deploy)) throw Error('Invalid deploy ID');
  const permalink = 'https://' + deploy + '--example-store.hosting.example.test';
  for (const host of [origin, permalink]) {
    for (const path of paths) {
      const response = await request(host + path);
      if (![401, 403].includes(response.status)) throw Error('Anonymous denial unconfirmed');
    }
  }
}

function checkResponse(response, status, dynamic) {
  const robots = new Set((response.robots ?? '').toLowerCase().split(',').map(value => value.trim()));
  if (response.status !== status || robots.size !== 2 || !robots.has('noindex') || !robots.has('nofollow')) {
    throw Error('Private response failed');
  }
  if (!dynamic) return;
  // A targeted CDN directive can override the browser policy on a shared cache.
  for (const policy of [response.cacheControl ?? '', response.cdnCacheControl, response.netlifyCacheControl]) {
    if (policy === undefined) continue;
    const cache = policy.toLowerCase().split(',').map(value => value.trim());
    if (!cache.includes('no-store') || cache.some(value => /^(?:public|s-maxage|durable)\b/.test(value))) {
      throw Error('Unexpected cache policy');
    }
  }
}

// Check the first hop only. Never fetch a destination supplied by a response.
export async function checkRedirects(request) {
  const query = '?filter=audio&filter=studio&sort=price-asc';
  const category = '/c/' + encodeURIComponent(readJson('prisma/fixtures/demo/catalog.uk.json').categories.electronics.slug);
  for (const [from, to, status] of [
    ['/en/catalog', '/catalog', 307],
    ['/uk/cabinet/wishlist', '/uk/wishlist', 308],
    [category, '/uk' + category, 308]
  ]) {
    const response = await request(origin + from + query);
    checkResponse(response, status, false);
    if (![to + query, origin + to + query].includes(response.location)) throw Error('Unexpected Preview redirect');
  }
}

// Compare only the public article, never a footer, script payload or personal page.
export async function checkNotices(request) {
  for (const locale of ['en', 'uk']) {
    const copy = readJson('prisma/fixtures/demo/pages.' + locale + '.json');
    const {choicesGuidance, contactGuidance, motionStorage, retentionGuidance} = readJson('messages/' + locale + '.json').Information;
    for (const slug of ['terms', 'cookie-policy', 'privacy-policy']) {
      const response = await request(origin + (locale === 'uk' ? '/uk/' : '/') + slug);
      checkResponse(response, 200, false);
      const article = /<article\b[^>]*>([\s\S]*?)<\/article>/.exec(response.body)?.[1];
      if (!article || !article.includes('>' + copy[slug].title + '</h1>')) throw Error('Unexpected notice');
      for (const {anchor, body} of copy[slug].sections) {
        const contact = slug === 'privacy-policy' && anchor === 'contact';
        const section = article.split('id="' + anchor + '"')[1]?.split('</li>')[0];
        const storage = slug === 'cookie-policy' && anchor === 'storage';
        const retention = slug === 'privacy-policy' && anchor === 'retention';
        const choices = slug === 'privacy-policy' && anchor === 'choices';
        const expected = contact ? contactGuidance : retention ? retentionGuidance :
          choices ? choicesGuidance : storage ? body + ' ' + motionStorage : body;
        if (!section?.includes('>' + expected + '</p>')) throw Error('Unexpected notice text');
        if (contact && (!section.includes('href="' + contactHref + '"') || !section.includes('>' + contactEmail + '<') ||
            section.includes('example.test/contact'))) throw Error('Unexpected support link');
      }
    }
  }
  const license = await request(origin + '/licenses/open-sans.txt');
  checkResponse(license, 200, false);
  if (license.body !== readFileSync('src/app/fonts/OFL.txt', 'utf8')) throw Error('Font license mismatch');
}

// Opt-in owner GETs. Never inspect or retain the contents of personal pages.
export async function checkRouteHeaders(request) {
  const check = async (path, {status = 200, dynamic = false, type = 'text/html'} = {}) => {
    const response = await request(origin + path);
    checkResponse(response, status, dynamic);
    if (response.contentType?.split(';')[0].trim().toLowerCase() !== type) throw Error('Unexpected media type');
    if (type.startsWith('image/') && /\bimmutable\b/i.test(response.cacheControl ?? '')) {
      throw Error('Unversioned asset marked immutable');
    }
  };
  for (const prefix of ['', '/uk']) {
    // Read the clean article again after the query variant to detect changed exclusion headers.
    await check(prefix + '/faq');
    await check(prefix + '/faq?from=a&from=b');
    await check(prefix + '/faq');
    await check(prefix + '/catalog?filter=audio&filter=studio&sort=price-asc', {dynamic: true});
    await check(prefix + '/cabinet', {dynamic: true});
    await check(prefix + '/p/missing.model', {status: 404, dynamic: true});
  }
  for (const path of images) await check(path, {type: 'image/jpeg'});
  await check('/favicon.svg', {type: 'image/svg+xml'});
}

// Explicit opt-in only. Use the public category tree, never readiness or a sign-in budget.
export async function checkTreeLimit(request, pause = ms => sleep(ms)) {
  const url = origin + '/api/catalog/tree?locale=en';
  async function read(status) {
    const response = await request(url);
    checkResponse(response, status, true);
    if (response.contentType?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      throw Error('Unexpected tree response');
    }
    const body = JSON.parse(response.body);
    if (status === 200 && (!Array.isArray(body) || !body.some(node => node.href?.startsWith('/c/')))) {
      throw Error('Missing catalog tree');
    }
    if (status === 429 && (body?.code !== 'RATE_LIMITED' || Object.keys(body).length !== 1 ||
        !/^(?:[1-9]|[1-5]\d|60)$/.test(response.retryAfter ?? '') ||
        !response.cacheControl.split(',').some(value => value.trim().toLowerCase() === 'private'))) {
      throw Error('Invalid tree refusal');
    }
    return response;
  }
  for (let i = 0; i < 30; i++) {
    await read(200);
    await pause(1000);
  }
  const refusal = await read(429);
  const seconds = Number(refusal.retryAfter);
  await pause(seconds * 1000 + 250);
  await read(200);
  return seconds;
}

export async function checkOwner(request) {
  const get = async (path, dynamic = true) => {
    const response = await request(origin + path);
    checkResponse(response, 200, dynamic);
    return response.body;
  };
  for (const locale of ['uk', 'en']) {
    const html = await get(locale === 'uk' ? '/uk' : '/');
    if (/<html\b[^>]*?\slang=["']([^"']+)["']/i.exec(html)?.[1] !== locale) throw Error('Unexpected language');
    const model = readJson('prisma/fixtures/hosted/catalog.' + locale + '.json').products['luna-round'];
    const result = JSON.parse(await get('/api/catalog/search?locale=' + locale + '&q=Luna'));
    if (!result.products.some(p => p.href === '/p/luna-round' && p.name === model.name)) throw Error('Catalog mismatch');
  }
  for (const [code, {path}] of Object.entries(probes)) {
    const response = await request(origin + path);
    checkResponse(response, 200, true);
    if (!probeReady(code, response.status, response.cacheControl, JSON.parse(response.body))) throw Error('Unhealthy');
  }
  const rules = (await get('/robots.txt', false)).split('\n')
    .map(line => line.split('#')[0].trim()).filter(Boolean);
  const sitemap = (await get('/sitemap.xml', false)).trim().replace(/^<\?xml\s[^?]*\?>\s*/, '');
  // Match the storefront's complete deny-all policy and empty document, including the root.
  if (rules.length !== 2 || !/^user-agent:\s*\*$/i.test(rules[0]) || !/^disallow:\s*\/$/i.test(rules[1]) ||
      !/^<urlset(?:\s+xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9")?\s*(?:\/>|>\s*<\/urlset>)$/.test(sitemap)) {
    throw Error('Indexing enabled');
  }
}
