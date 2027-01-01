import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import type {Client} from 'pg';
import type {APIRequestContext, Page, Request} from 'playwright-core';
import en from '../../messages/en.json';
import {articles} from '../../scripts/verification/artifact.mjs';

type SignIn = (page: Page, email: string) => Promise<void>;
const markers = ['alpha-recipient@example.test', 'beta-recipient@example.test'];
const card = 'data-product="arco-studio"';

export async function checkSeededRendering() {
  const manifest = JSON.parse(await readFile('.next/prerender-manifest.json', 'utf8'));
  const expected = ['/_global-error', '/_not-found', '/robots.txt'];
  for (const locale of ['en', 'uk']) {
    for (const slug of articles) {
      // The manifest uses the internal route, even when English URLs have no prefix.
      const path = '/' + locale + '/' + slug;
      expected.push(path);
      assert.equal(manifest.routes[path]?.initialRevalidateSeconds, 60, path);
    }
  }
  assert.deepEqual(Object.keys(manifest.routes).sort(), expected.sort());
  console.log('PASSED seeded prerender inventory and 18 article revalidation intervals');
}

function checkHeaders(headers: Record<string, string>) {
  assert.equal(headers['x-content-type-options'], 'nosniff');
  assert.equal(headers['referrer-policy'], 'same-origin');
  assert.equal(headers['permissions-policy'], 'camera=(), microphone=(), geolocation=()');
}

function privateRead(headers: Record<string, string>) {
  assert.match(headers['cache-control'] ?? '', /\bno-store\b/);
  assert.doesNotMatch(headers['cache-control'], /\bpublic\b|s-maxage/);
}

// Wait for the specific navigation or action before leaving the document.
// Speculative prefetches can be cancelled as the browser changes routes.
async function componentResponse(page: Page, path: string, method: 'GET' | 'POST', recipient: number) {
  const response = await page.waitForResponse(res => res.request().method() === method &&
    new URL(res.url()).pathname === path && res.headers()['content-type']?.includes('text/x-component') &&
    !res.request().headers()['next-router-prefetch']);
  assert.equal(response.status(), 200);
  checkHeaders(response.headers());
  privateRead(response.headers());
  if (method === 'GET') assert.match(response.headers().vary ?? '', /\bRSC\b/i);
  const text = await response.text();
  for (const [i, marker] of markers.entries()) assert.equal(text.includes(marker), recipient === i, path);
}

async function documents(request: APIRequestContext, owner: number) {
  for (const prefix of ['/uk', '']) {
    for (const path of ['/cabinet', '/checkout', '/cart', '/wishlist', '/cabinet/orders']) {
      const res = await request.get(prefix + path);
      assert.equal(res.status(), 200, path);
      checkHeaders(res.headers());
      privateRead(res.headers());
      const html = await res.text();
      for (const [index, marker] of markers.entries()) {
        assert.equal(html.includes(marker), owner === index && ['/cabinet', '/checkout'].includes(path), path);
      }
    }
    const article = await request.get(prefix + '/faq');
    assert.equal(article.status(), 200);
    const headers = article.headers();
    checkHeaders(headers);
    assert.match(headers['cache-control'], /s-maxage=60\b/);
    assert.ok(!headers['set-cookie']);
    assert.doesNotMatch(headers['content-security-policy'], /'nonce-/);
    const html = await article.text();
    assert.ok(markers.every(marker => !html.includes(marker)));
  }
}

async function checkSessionReturns(tab: Page, seconds: number) {
  const endpoint = '**/api/auth/get-session';
  let reads = 0;
  const count = (request: Request) => {
    if (new URL(request.url()).pathname === '/api/auth/get-session') reads++;
  };
  await tab.goto('/catalog', {waitUntil: 'networkidle'});
  tab.on('request', count);
  try {
    // Shift only this document's clock. Keep the auth server and expiry timers on real time.
    const start = await tab.evaluate(() => Date.now());
    const focus = (elapsed: number) => tab.evaluate(time => {
      Date.now = () => time;
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    }, start + elapsed * 1000);
    await focus(0);
    await focus(seconds - 10);
    assert.equal(reads, 0);
    const [due] = await Promise.all([tab.waitForResponse(endpoint), focus(seconds)]);
    assert.equal(due.status(), 200);
    await due.finished();
    await tab.waitForLoadState('networkidle');
    await focus(seconds + 1);
    assert.equal(reads, 1);
    const [restored] = await Promise.all([tab.waitForResponse(endpoint), tab.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted: true}));
    })]);
    assert.equal(restored.status(), 200);
    assert.equal(reads, 2);
  } finally {
    tab.off('request', count);
    await tab.goto('about:blank');
  }
}

export async function checkPrivateViews([first, second, guest]: Page[], sql: Client, nonce: string,
  signIn: SignIn, signOut: (page: Page) => Promise<void>) {
  let violations = 0;
  first.on('console', event => {
    if (event.type() === 'error' && /Content Security Policy/i.test(event.text())) violations++;
  });
  const emails = markers.map((_, i) => 'viewer-' + i + '-' + nonce + '@example.test');
  for (const [i, page] of [first, second].entries()) {
    await page.goto('/cabinet');
    await signIn(page, emails[i]);
    const result = await sql.query(`UPDATE "Customer" SET "orderEmail"=$1
      WHERE "userId"=(SELECT id FROM "User" WHERE email=$2)`, [markers[i], emails[i]]);
    assert.equal(result.rowCount, 1);
  }
  for (const [page, i] of [[first, 0], [second, 1], [guest, -1], [first, 0]] as const) {
    await documents(page.request, i);
    const res = await page.request.get('/api/auth/get-session');
    privateRead(res.headers());
    const session = await res.json();
    if (i < 0) assert.ok(session === null);
    else {
      assert.deepEqual(Object.keys(session.user).sort(), ['id', 'name']);
      assert.deepEqual(Object.keys(session.session), ['expiresAt']);
    }
    const home = await page.request.get('/api/account/home?locale=en',
      {headers: session ? {'x-store-owner': session.user.id} : {}});
    assert.equal(home.status(), session ? 200 : 401);
    privateRead(home.headers());
    assert.match(home.headers().vary, /Cookie/i);
    const data = await home.text();
    assert.ok(markers.every(marker => !data.includes(marker)));
  }

  await checkSessionReturns(guest, 300);
  await checkSessionReturns(first, 60);
  console.log('PASSED private and shared document matrix and session returns');
  const firstRead = await first.goto('/cabinet');
  const secondRead = await first.reload();
  const policy = secondRead!.headers()['content-security-policy'];
  assert.match(policy, /'nonce-/);
  assert.ok(firstRead!.headers()['content-security-policy'] !== policy);
  assert.ok(await first.evaluate(csp => Array.from(document.scripts).some(script =>
    script.nonce && csp.includes("'nonce-" + script.nonce + "'")), policy));
  assert.equal(await first.locator('.profile-contact [name=email]').inputValue(), markers[0]);
  await first.locator('.profile-nav a[href="/cabinet/orders"]').click();
  await first.waitForURL('**/cabinet/orders');
  await first.goBack();
  assert.equal(await first.locator('.profile-contact [name=email]').inputValue(), markers[0]);
  await Promise.all([componentResponse(first, '/faq', 'POST', -1), first.goto('/faq')]);
  await first.getByRole('button', {name: en.Auth.account, exact: true}).first().waitFor();
  await signOut(first);
  await first.goBack();
  await first.getByText(en.Profile.signIn, {exact: true}).waitFor();
  assert.equal(await first.locator('.profile-contact').count(), 0);
  await Promise.all([componentResponse(first, '/cabinet', 'GET', 1), signIn(first, emails[1])]);
  assert.equal(await first.locator('.profile-contact [name=email]').inputValue(), markers[1]);
  assert.ok(!(await first.locator('main').innerText()).includes(emails[0]));
  await documents(first.request, 1);
  assert.equal(violations, 0);

  // Expire only the synthetic shopper in the disposable E2E database.
  const expired = await sql.query(`UPDATE "Session" SET "expiresAt"=CURRENT_TIMESTAMP
    WHERE "userId"=(SELECT id FROM "User" WHERE email=$1)`, [emails[1]]);
  assert.ok(expired.rowCount);
  await second.goto('/uk/cabinet');
  assert.equal(await second.locator('.profile-contact').count(), 0);
  await documents(second.request, -1);
  console.log('PASSED isolated account documents, actions, navigation, logout, switch and expiry');
}

async function refreshArticle(request: APIRequestContext, sql: Client) {
  const title = "Studio <sample> & O'Brien";
  const read = async (path: string) => {
    const result = await request.get(path);
    assert.equal(result.status(), 200);
    assert.match(result.headers()['cache-control'], /s-maxage=60\b/);
    return result.text();
  };
  const path = '/faq';
  assert.ok(!(await read(path)).includes('Studio &lt;sample&gt;'));
  const updated = await sql.query(`UPDATE "ContentPageTranslation" SET title=$1, "updatedAt"=CURRENT_TIMESTAMP
    WHERE "pageSlug"='faq' AND locale='en'`, [title]);
  assert.equal(updated.rowCount, 1);
  const start = Date.now();
  for (;;) {
    const html = await read(path);
    if (html.includes('Studio &lt;sample&gt; &amp; O')) {
      assert.ok(!html.includes('<sample>'));
      assert.ok(!(await read('/uk/faq')).includes('Studio &lt;sample&gt;'));
      console.log('Evidence FAQ change observed after', Math.ceil((Date.now() - start) / 1000), 'seconds');
      return;
    }
    assert.ok(Date.now() - start < 90_000, 'Expected the updated article after regeneration');
    await delay(2000);
  }
}

async function checkCatalog(page: Page, sql: Client) {
  const request = page.request;
  const read = async (path: string) => {
    const response = await request.get(path);
    assert.equal(response.status(), 200, path);
    privateRead(response.headers());
    return response.text();
  };
  const listing = '/catalog?collection=demo-listening-corner';
  const detail = '/p/arco-studio';
  const search = '/api/catalog/search?locale=en&q=Arco';
  const sitemap = async () => {
    const response = await request.get('/sitemap.xml');
    assert.equal(response.status(), 200);
    return response.text();
  };
  const suggestions = async () => JSON.parse(await read(search)).products as {image: string; href: string}[];
  const firstImage = async () => {
    await page.goto(detail);
    const photo = page.locator('.detail-stage .detail-photo img').first();
    await photo.evaluate((img: HTMLImageElement) => img.decode());
    return photo.evaluate((img: HTMLImageElement) => new URL(img.currentSrc).searchParams.get('url'));
  };
  const original = '/demo-catalog/arco-studio.jpg', replacement = '/demo-catalog/arco-studio-detail.jpg';
  assert.equal(await firstImage(), original);
  assert.equal((await suggestions())[0].image, original);
  assert.ok((await read(listing)).includes(card));
  assert.ok((await read('/')).includes(card));
  assert.ok(!(await sitemap()).includes('/p/arco-studio'));
  const chunk = await page.locator('script[src*="/_next/static/"]').first().getAttribute('src');
  assert.ok(chunk);
  assert.match((await request.get(chunk)).headers()['cache-control'], /immutable/);
  const photo = await request.get(original);
  assert.equal(photo.status(), 200);
  assert.doesNotMatch(photo.headers()['cache-control'], /immutable/);

  // Both files ship with this build. Move the detail photo to the first position.
  const changed = await sql.query(`UPDATE "ProductMedia" SET "sortOrder"=-1 WHERE url=$1
    AND "productId"=(SELECT id FROM "Product" WHERE slug='arco-studio')`, [replacement]);
  assert.equal(changed.rowCount, 1);
  assert.equal(await firstImage(), replacement);
  assert.equal((await suggestions())[0].image, replacement);
  const label = "Arco <Studio> & O'Brien";
  await sql.query(`UPDATE "ProductTranslation" SET name=$1 WHERE locale='en' AND
    "productId"=(SELECT id FROM "Product" WHERE slug='arco-studio')`, [label]);
  await page.goto('/catalog?q=' + encodeURIComponent(label));
  // A hidden streamed segment can briefly coexist with the live results.
  const grid = page.locator('main .listing-results:visible .product-grid');
  const title = grid.locator('[data-product="arco-studio"] .card-title');
  assert.equal(await title.innerText(), label);
  assert.equal(await title.locator('studio').count(), 0);
  assert.ok((await read('/')).includes('Arco &lt;Studio&gt; &amp; O'));

  await sql.query(`UPDATE "ProductVariant" SET stock=0 WHERE "productId"=(SELECT id FROM "Product" WHERE slug='arco-studio')`);
  assert.ok(!(await read('/')).includes(card));
  await page.goto(listing);
  const cards = grid.locator('[data-product]');
  assert.equal(await cards.last().getAttribute('data-product'), 'arco-studio');
  await cards.last().getByText(en.ProductCard.soldOut, {exact: true}).waitFor();
  assert.ok(!(await read(listing + '&inStock=1')).includes(card));
  assert.equal((await suggestions())[0].href, '/p/arco-studio');
  await read(detail);
  await sql.query(`UPDATE "Product" SET status='ARCHIVED' WHERE slug='arco-studio'`);
  for (const prefix of ['/uk', '']) {
    assert.ok(!(await read(prefix || '/')).includes(card));
    assert.ok(!(await read(prefix + '/catalog?collection=demo-listening-corner')).includes(card));
    assert.ok(!(await read('/api/catalog/search?locale=' + (prefix ? 'uk' : 'en') + '&q=Arco')).includes('/p/arco-studio'));
    const removed = await request.get(prefix + '/p/arco-studio');
    assert.equal(removed.status(), 404);
    privateRead(removed.headers());
  }
  assert.ok(!(await sitemap()).includes('/p/arco-studio'));
  console.log('PASSED media replacement, literal text, stock and product withdrawal');
}

export async function checkPublicFreshness(guest: Page, sql: Client) {
  await checkCatalog(guest, sql);
  await refreshArticle(guest.request, sql);
}
