import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import type {Client} from 'pg';
import type {Browser, Page} from 'playwright-core';
import uk from '../../prisma/fixtures/demo/catalog.uk.json';
import en from '../../prisma/fixtures/demo/catalog.en.json';

// Independent inventory. A new route must be reviewed before changing these expectations.
const paths = ['/', '/demo', '/about-us', '/faq', '/guarantee', '/shipping-terms', '/return-refund',
  '/public-offer', '/terms', '/privacy-policy', '/cookie-policy'];
const locales = ['uk', 'en'] as const;
type Languages = Partial<Record<typeof locales[number], string>>;

function pair(origin: string, path: string): Languages {
  return {en: origin + path, uk: origin + '/uk' + (path === '/' ? '' : path)};
}

async function sitemap(page: Page, origin: string, missing: string[] = []) {
  const response = await page.request.get('/sitemap.xml', {maxRedirects: 0});
  assert.equal(response.status(), 200);
  const rows = await page.evaluate(xml => {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    return [...doc.querySelectorAll('url')].map(entry => ({
      url: entry.querySelector('loc')?.textContent,
      languages: Object.fromEntries([...entry.getElementsByTagNameNS('http://www.w3.org/1999/xhtml', 'link')]
        .map(link => [link.getAttribute('hreflang'), link.getAttribute('href')]))
    }));
  }, await response.text());
  const expected = paths.flatMap(path => {
    const languages = pair(origin, path);
    for (const locale of locales) if (missing.includes(languages[locale]!)) delete languages[locale];
    return Object.values(languages).map(url => ({url, languages}));
  });
  assert.equal(rows.length, expected.length);
  assert.deepEqual(new Map(rows.map(row => [row.url, row.languages])), new Map(expected.map(row => [row.url, row.languages])));
}

async function documentInfo(page: Page, path: string) {
  const response = await page.request.get(path, {maxRedirects: 0});
  const data = await page.evaluate(html => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    return {
      title: doc.title, description: doc.querySelector('meta[name="description"]')?.getAttribute('content'),
      robots: [...doc.querySelectorAll('meta[name="robots"]')].map(el => el.getAttribute('content')).join(','),
      canonical: doc.querySelector('link[rel="canonical"]')?.getAttribute('href'),
      languages: Object.fromEntries([...doc.querySelectorAll('link[rel="alternate"][hreflang]')]
        .map(el => [el.getAttribute('hreflang'), el.getAttribute('href')])),
      share: Object.fromEntries([...doc.querySelectorAll('meta[property^="og:"]')]
        .map(el => [el.getAttribute('property'), el.getAttribute('content')])),
      card: doc.querySelector('meta[name="twitter:card"]')?.getAttribute('content'),
      cardImage: doc.querySelector('meta[name="twitter:image"]')?.getAttribute('content')
    };
  }, await response.text());
  return {...data, status: response.status(), header: response.headers()['x-robots-tag'] ?? ''};
}

async function checkPages(page: Page, origin: string) {
  const robots = await page.request.get('/robots.txt', {maxRedirects: 0});
  assert.equal(robots.status(), 200);
  const rules = await robots.text();
  assert.ok(rules.includes('Sitemap: ' + origin + '/sitemap.xml'));
  assert.match(rules, /^Allow: \/$/m);
  assert.doesNotMatch(rules, /^Disallow: \/(uk\/)?(catalog|p\/|c\/|$)/m);

  const category = {uk: origin + '/uk/c/' + encodeURIComponent(uk.categories.electronics.slug),
    en: origin + '/c/' + en.categories.electronics.slug};
  for (const locale of locales) {
    const prefix = locale === 'uk' ? '/uk' : '';
    for (const path of [...paths, '/catalog', '/c', '/p/deskbeam']) {
      const languages = path === '/c' ? category : pair(origin, path);
      const canonical = languages[locale]!;
      const clean = new URL(canonical).pathname;
      const variants = path === '/p/deskbeam' ? ['?sku=FB-DBM-STD&reviewPage=2'] :
        path === '/c' || path === '/catalog' ? ['?q=desk&sort=price-asc', '?page=2&inStock=1&filter=a&filter=b'] :
        ['/', '/demo', '/faq'].includes(path) ? ['?from=a&from=b'] : [];
      for (const suffix of ['', ...variants]) {
        const url = clean + suffix;
        const info = await documentInfo(page, url);
        assert.equal(info.status, 200, url);
        assert.equal(info.canonical, canonical, url);
        assert.deepEqual(info.languages, languages, url);
        assert.ok(info.title && info.description, url);
        assert.equal(info.share['og:url'], canonical, url);
        assert.equal(info.share['og:title'], info.title, url);
        assert.equal(info.share['og:description'], info.description, url);
        assert.equal(info.share['og:locale'], locale === 'uk' ? 'uk_UA' : 'en_US', url);
        const image = path === '/p/deskbeam' ? '/demo-catalog/deskbeam.jpg' : '/brand/foghornbay-share.png';
        assert.equal(info.share['og:image'], origin + image, url);
        assert.equal(info.cardImage, origin + image, url);
        if (path !== '/p/deskbeam') {
          assert.equal(info.share['og:image:width'], '640');
          assert.equal(info.share['og:image:height'], '640');
          assert.equal(info.share['og:image:type'], 'image/png');
        }
        assert.equal(info.card, 'summary', url);
        if (!suffix && paths.includes(path)) {
          assert.doesNotMatch(info.header + ' ' + info.robots, /\bnoindex\b/, url);
        } else {
          assert.match(info.header, /\bnoindex\b/, url);
          assert.doesNotMatch(info.robots, /\bindex\b/, url);
          // A cached article shares the neutral clean document. Its query exclusion travels in the header.
          if (path !== '/faq') assert.match(info.robots, /\bnoindex\b/, url);
        }
      }
    }
    // A query request must not change the next clean hit on the same cached article.
    assert.equal((await documentInfo(page, prefix + '/faq')).header, '');
    for (const path of ['/cart', '/checkout', '/wishlist', '/cabinet', '/cabinet/orders', '/unknown', '/p/missing.model', '/c/unknown']) {
      const info = await documentInfo(page, prefix + path);
      assert.equal(info.status, /unknown|missing/.test(path) ? 404 : 200, path);
      assert.match(info.header, /\bnoindex\b/, path);
      assert.match(info.robots, /\bnoindex\b/, path);
    }
  }
  for (const image of ['/brand/foghornbay-share.png', '/demo-catalog/deskbeam.jpg']) {
    const file = await page.request.get(image, {maxRedirects: 0});
    assert.equal(file.status(), 200);
    assert.match(file.headers()['content-type'], /^image\//);
  }
  for (const [from, to] of [['/en', '/'], ['/uk/demo/', '/uk/demo'], ['/en/demo', '/demo'], ['/en/p/deskbeam', '/p/deskbeam'],
    ['/cabinet/wishlist', '/wishlist'], ['/uk/cabinet/wishlist', '/uk/wishlist'], ['/en/cabinet/wishlist', '/wishlist']]) {
    const query = '?sku=FB-DBM-STD&filter=a&filter=b';
    const redirect = await page.request.get(from + query, {maxRedirects: 0});
    assert.ok([307, 308].includes(redirect.status()), from);
    assert.equal(new URL(redirect.headers().location, origin).href, origin + to + query);
    assert.equal((await page.request.get(to + query, {maxRedirects: 0})).status(), 200);
  }
}

async function checkWithdrawal(page: Page, origin: string, sql: Client) {
  const withdrawal = await sql.query(`UPDATE "ContentPageTranslation" SET "publishedAt"=NULL
    WHERE "pageSlug"='guarantee' AND locale='uk'`);
  assert.equal(withdrawal.rowCount, 1);
  const missing = await sql.query(`DELETE FROM "ContentPageTranslation" WHERE "pageSlug"='terms' AND locale='en'`);
  assert.equal(missing.rowCount, 1);
  await sitemap(page, origin, [origin + '/uk/guarantee', origin + '/terms']);
  const start = Date.now();
  for (;;) {
    const removed = await Promise.all(['/uk/guarantee', '/terms'].map(path => documentInfo(page, path)));
    const [enOnly, ukOnly] = await Promise.all(['/guarantee', '/uk/terms'].map(path => documentInfo(page, path)));
    assert.equal(enOnly.status, 200);
    assert.equal(ukOnly.status, 200);
    if (removed.every(info => info.status === 404) && !enOnly.languages.uk && !ukOnly.languages.en) {
      for (const info of removed) {
        assert.match(info.robots, /\bnoindex\b/);
        assert.ok(!info.canonical);
      }
      assert.deepEqual(enOnly.languages, {en: origin + '/guarantee'});
      assert.deepEqual(ukOnly.languages, {uk: origin + '/uk/terms'});
      return;
    }
    assert.ok(Date.now() - start < 90_000, 'Expected regenerated 404s and reciprocal alternate removal');
    await delay(2000);
  }
}

export async function checkIndexing(browser: Browser, origin: string, sql: Client) {
  assert.equal(origin, 'http://localhost:3146');
  const page = await browser.newPage({baseURL: origin});
  try {
    await sitemap(page, origin);
    await checkPages(page, origin);
    console.log('PASSED 22 sitemap entries, bilingual metadata, headers, redirects and exclusions');
    await checkWithdrawal(page, origin, sql);
    console.log('PASSED presentation-indexing including withdrawal and missing translation');
  } finally {await page.close();}
}
