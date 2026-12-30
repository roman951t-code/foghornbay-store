import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {writeFile} from 'node:fs/promises';
import type {Client} from 'pg';
import type {Browser, Page} from 'playwright-core';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import terms from '../../scripts/mixed-load/terms.uk.json';
import {addSelectedSku, address, browserProfile, signIn} from './journeys';
import {swipeGallery, swipePhoto} from './product-detail';
import {loadHostedCatalog} from '../../prisma/seed/hosted';

const sku = 'FB-LNR-LONG';

async function discovery(page: Page, prefix: string, root: string, soldOut: string[]) {
  const seen = [];
  let arrivals = 0, offers = 0;
  for (let number = 1; number <= 5; number++) {
    await page.goto(prefix + '/c/' + encodeURIComponent(root) + '?sort=price-asc&perPage=20&page=' + number);
    const cards = page.locator('.listing-results .product-card:visible');
    await cards.first().waitFor();
    assert.equal(await cards.count(), number === 5 ? 4 : 20);
    arrivals += await cards.locator('.card-new:visible').count();
    offers += await cards.locator('.quantity-offer:visible').count();
    assert.equal(await cards.locator('.card-copy:has(.card-discount) .quantity-offer').count(), 0);
    seen.push(...await cards.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-product'))));
  }
  assert.equal(new Set(seen).size, 84);
  assert.equal(arrivals, 8);
  assert.equal(offers, 6); // Four have ordinary markdowns and two are sold out.
  assert.deepEqual(seen.slice(-soldOut.length).sort(), soldOut);
  await page.goto(prefix + '/catalog');
  await page.locator('.listing-results .product-card a.card-new').first().click();
  await page.waitForURL(prefix + '/catalog?new=1');
  const arrivalsGrid = page.locator('.listing-results .product-card:visible');
  await arrivalsGrid.first().waitFor();
  assert.equal(await arrivalsGrid.count(), 8);
  assert.equal(await arrivalsGrid.locator('a.card-new[href="' + prefix + '/catalog?new=1"]').count(), 8);
  assert.equal(await page.locator('main h1').innerText(), (prefix ? uk : en).Directory.newArrivals);
  await page.goto(prefix + '/catalog?attr.display=3-5-in');
  const filtered = page.locator('.listing-results .product-card:visible');
  await filtered.first().waitFor();
  assert.deepEqual(await filtered.evaluateAll(cards => cards.map(card => card.getAttribute('data-product'))), ['terra-play']);
  await page.goto(prefix + '/catalog?q=Luna%20Round');
  await page.locator('.listing-results [data-product=luna-round] h3 a:visible').click();
  await page.waitForURL(url => url.pathname === prefix + '/p/luna-round');
}

async function checkCameraMatches(page: Page, locale: 'uk' | 'en') {
  const prefix = locale === 'uk' ? '/uk' : '';
  const term = locale === 'uk' ? terms.camera : 'camera';
  const hint = (prefix ? uk : en).Search.descriptionMatch;
  await page.goto(prefix || '/');
  const search = page.locator('.store-search');
  const reply = page.waitForResponse(r => {
    const url = new URL(r.url());
    return url.pathname === '/api/catalog/search' && url.searchParams.get('q')?.toLowerCase() === term.toLowerCase();
  });
  await search.getByRole('combobox').fill(term);
  const products: {href: string; name: string}[] = (await (await reply).json()).products;
  assert.equal(products.length, 6);
  const links = search.locator('.suggestions-products a.suggestion:not(.suggestion-category)');
  await links.nth(5).waitFor();
  assert.deepEqual(await links.evaluateAll(rows => rows.map(row => row.getAttribute('href'))),
    products.map(product => prefix + product.href));
  for (const [i, product] of products.entries()) {
    const link = links.nth(i);
    if (product.name.toLowerCase().includes(term.toLowerCase())) {
      assert.equal((await link.locator('mark').first().innerText()).toLowerCase(), term.toLowerCase());
      assert.equal(await link.locator('.suggestion-match').count(), 0);
    } else {
      assert.equal(await link.locator('.suggestion-match').textContent(), hint);
      assert.equal(await link.getAttribute('aria-description'), hint);
    }
  }
  if (locale === 'uk') {
    assert.equal(await links.filter({has: page.locator('mark')}).count(), 5);
    assert.equal(await links.filter({has: page.locator('.suggestion-match')}).getAttribute('href'), '/uk/p/steadypod');
  }
  console.log('PASSED camera suggestions', locale);
}

async function checkExampleCards(page: Page, prefix: string) {
  await page.goto(prefix + '/wishlist?shared=arco-studio.dockline-seven.axis-pad');
  const cards = page.locator('main .product-card:visible');
  await cards.nth(2).waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await cards.count(), 3);
  assert.equal(await page.locator('main .filter-collections').count(), 0);
  assert.equal(await cards.locator('.card-discount del').count(), 1);
  assert.equal(await cards.locator('.card-reviews .rating-stars > span').count(), 2);
  const similar = page.locator('main [data-product="axis-pad"] a[href$="?inStock=1"]');
  assert.equal(await similar.count(), 1);
  assert.ok(await cards.evaluateAll(items => items.every(el => {
    const title = el.querySelector('.card-title span')!.getBoundingClientRect();
    const price = el.querySelector('.card-price')!.getBoundingClientRect();
    const gap = price.top - title.bottom;
    return gap >= 0 && gap <= 20 && [...el.querySelectorAll('.card-prices, .card-discount, .card-reviews')]
      .every(row => row.scrollWidth <= row.clientWidth + 1);
  })));
  const card = page.locator('main [data-product="arco-studio"]');
  await card.evaluate(el => el.scrollIntoView({block: 'center', behavior: 'instant'}));
  const price = await card.evaluate(el => {
    const title = el.querySelector('.card-title a');
    const reviews = el.querySelector('.card-reviews a');
    const body = el.querySelector('.card-copy')!.getBoundingClientRect();
    const points = ['.card-price', '.card-discount', '.rating-stars', '.card-reviews a'].map(selector => {
      const node = el.querySelector(selector)!;
      const rect = node.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      const expected = node === reviews ? reviews : title;
      if (document.elementFromPoint(x, y)?.closest('a') !== expected) throw Error('Wrong link over ' + selector);
      return {x, y};
    });
    if (document.elementFromPoint(body.left + 12, body.bottom - 5)?.closest('a') !== title) {
      throw Error('Card padding does not open the product');
    }
    return points[0];
  });
  if (page.viewportSize()!.width < 1200) await page.touchscreen.tap(price.x, price.y);
  else await page.mouse.click(price.x, price.y);
  await page.waitForURL(prefix + '/p/arco-studio');
}

async function galleries(page: Page, prefix: string, alt: Record<string, string>, width: number, theme: string, dir: string) {
  await page.goto(prefix + '/p/luna-round');
  await page.locator('html.' + theme).waitFor();
  const stage = page.locator('.detail-stage:visible');
  const thumbs = page.locator('.detail-thumbs button');
  assert.equal(await thumbs.count(), 4);
  const photos = stage.locator('img');
  assert.deepEqual(await photos.evaluateAll(images => images.map(i => i.getAttribute('alt'))),
    ['main', 'detail', 'side', 'back'].map(kind => alt[kind]));
  await stage.evaluate(el => el.scrollIntoView({block: 'center', behavior: 'instant'}));
  // Visit each slide so the browser can load offscreen images on wide viewports.
  for (let index = 0; index < 4; index++) {
    if (index) await stage.press('ArrowRight');
    await thumbs.nth(index).and(page.locator('[aria-current]')).waitFor({state: 'attached'});
    await page.waitForFunction(i => {
      const img = document.querySelectorAll<HTMLImageElement>('.detail-stage img')[i];
      return img?.complete && img.naturalWidth > 0;
    }, index);
  }
  await stage.press('Home');
  await thumbs.first().and(page.locator('[aria-current]')).waitFor({state: 'attached'});
  const measurement = await photos.evaluateAll(async images => {
    await Promise.all(images.map(img => (img as HTMLImageElement).decode()));
    const names = images.map(img => (img as HTMLImageElement).currentSrc);
    const requests = performance.getEntriesByType('resource').filter(e => names.includes(e.name)) as PerformanceResourceTiming[];
    return {photos: requests.length, bytes: requests.reduce((n, r) => n + r.encodedBodySize, 0),
      primaryMs: Math.round(requests.find(r => r.name === names[0])?.responseEnd ?? 0),
      lastResponseMs: Math.round(Math.max(0, ...requests.map(r => r.responseEnd)))};
  });
  assert.equal(measurement.photos, 4);
  assert.ok(measurement.bytes > 0 && measurement.primaryMs > 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (width < 1200) await swipeGallery(page);
  else await thumbs.nth(1).click();
  await thumbs.nth(1).and(page.locator('[aria-current]')).waitFor({state: 'attached'});
  await stage.press('End');
  await thumbs.last().and(page.locator('[aria-current]')).waitFor({state: 'attached'});
  if (width === 768) await stage.tap();
  else await stage.press(width === 320 && theme === 'dark' ? 'Space' : 'Enter');
  const zoom = page.locator('.gallery-modal');
  await zoom.locator('.gallery-view:focus').waitFor();
  assert.equal(await zoom.getByRole('img').getAttribute('alt'), alt.back);
  if (width < 1200) {
    await swipePhoto(page, zoom.locator('.gallery-viewport'), 'left');
    await zoom.getByRole('img', {name: alt.main, exact: true}).waitFor();
    await swipePhoto(page, zoom.locator('.gallery-viewport'), 'right');
    await zoom.getByRole('img', {name: alt.back, exact: true}).waitFor();
  }
  await page.keyboard.press('ArrowLeft');
  await zoom.getByRole('img', {name: alt.side, exact: true}).waitFor();
  await page.keyboard.press('Escape');
  await zoom.waitFor({state: 'hidden'});
  assert.equal(await thumbs.last().getAttribute('aria-current'), 'true');
  await page.locator('label').filter({has: page.locator('input[value="' + sku + '"]')}).click();
  await page.waitForURL(url => url.searchParams.get('sku') === sku);
  await page.reload();
  await page.locator('.detail-code').filter({hasText: sku}).waitFor();
  await page.locator('.detail-stage img').first().evaluate(img => (img as HTMLImageElement).decode());
  await page.locator('.detail-gallery').screenshot({path: join(dir, 'gallery-' + (prefix ? 'uk' : 'en') + '-' + width + '-' + theme + '.png')});
  return {locale: prefix ? 'uk' : 'en', width, theme, ...measurement};
}

async function purchase(page: Page, email: string, sql: Client) {
  await addSelectedSku(page);
  await page.locator('header .header-cart').click();
  await page.getByRole('dialog').getByRole('link', {name: en.Cart.checkout, exact: true}).click();
  await page.locator('.checkout-login').waitFor();
  await signIn(page, email);
  await page.locator('.checkout-lines').getByText(sku, {exact: false}).waitFor();
  await address(page, email, en.Checkout);
  await page.getByRole('button', {name: en.Checkout.place, exact: true}).filter({visible: true}).first().click();
  const id = await page.locator('[data-order-id]').innerText();
  await page.reload();
  assert.equal(await page.locator('[data-order-id]').innerText(), id);
  const stock = async () => (await sql.query('SELECT stock FROM "ProductVariant" WHERE sku = $1', [sku])).rows[0].stock;
  assert.equal(await stock(), 4);
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM "Order"')).rows[0].n, 1);
}

type CatalogFiles = Awaited<ReturnType<typeof loadHostedCatalog>>['files'];

async function checkOptimizedPhotos(page: Page, files: CatalogFiles) {
  const largest = ['/demo-catalog/', '/hosted-catalog/'].map(root => files
    .filter(file => file.url.startsWith(root)).sort((a, b) => b.bytes - a.bytes)[0]);
  const galleries = files.filter(file => ['luna-round', 'trail-tripod'].includes(file.slug));
  assert.equal(galleries.length, 8);
  const sample = new Set([...largest, ...galleries]);
  const bytes = {avif: 0, webp: 0};
  for (const file of sample) {
    const path = '/_next/image?' + new URLSearchParams({url: file.url, w: '384', q: '75'});
    // A cached format must never satisfy a request for the other format, even with a validator.
    const tags = new Map<string, string>();
    let previous = '';
    for (const format of ['avif', 'webp', 'avif', 'webp'] as const) {
      const accept = 'image/' + format;
      const headers: Record<string, string> = {accept};
      if (previous) headers['if-none-match'] = previous;
      const response = await page.request.get(path, {headers, maxRedirects: 0});
      try {
        assert.equal(response.status(), 200, file.url);
        const metadata = response.headers();
        assert.equal(metadata['content-type'], accept);
        assert.match(metadata.vary ?? '', /(?:^|,)\s*accept\s*(?:,|$)/i);
        assert.doesNotMatch(metadata['cache-control'] ?? '', /immutable/i);
        assert.ok(!metadata['set-cookie']);
        const tag = metadata.etag;
        assert.ok(tag && tag !== previous);
        previous = tag;
        if (tags.has(format)) {
          assert.equal(tag, tags.get(format));
          continue;
        }
        tags.set(format, tag);
        const body = await response.body();
        const size = await page.evaluate(async ({encoded, type}) => {
          const data = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
          const image = await createImageBitmap(new Blob([data], {type}));
          try {return [image.width, image.height];} finally {image.close();}
        }, {encoded: body.toString('base64'), type: accept});
        assert.deepEqual(size, [384, Math.round(384 * file.height / file.width)], file.url);
        bytes[format] += body.length;
      } finally {await response.dispose();}
    }
  }
  console.log('PASSED optimized gallery formats and validators', sample.size, JSON.stringify(bytes));
}

async function checkDelivery(page: Page, sql: Client, files: CatalogFiles) {
  await checkOptimizedPhotos(page, files);
  for (const file of files) {
    const response = await page.request.get(file.url);
    try {
      assert.equal(response.status(), 200, file.url);
      assert.doesNotMatch(response.headers()['cache-control'], /immutable/);
      assert.equal(createHash('sha256').update(await response.body()).digest('hex'), file.sha256, file.url);
    } finally {await response.dispose();}
  }
  const checkPrimary = async (url: string) => {
    await page.goto('/p/luna-round');
    const image = page.locator('.detail-stage img').first();
    await image.evaluate(img => (img as HTMLImageElement).decode());
    assert.equal(await image.evaluate(img => new URL((img as HTMLImageElement).currentSrc).searchParams.get('url')), url);
    const search = await page.request.get('/api/catalog/search?locale=en&q=Luna%20Round');
    assert.equal(search.status(), 200);
    assert.equal((await search.json()).products[0].image, url);
  };
  await checkPrimary('/hosted-catalog/luna-round.jpg');
  // Run last, in the browser runner's disposable database only.
  const replacement = '/hosted-catalog/luna-round-back.jpg';
  const moved = await sql.query(`UPDATE "ProductMedia" SET "sortOrder" = -1 WHERE url = $1
    AND "productId" = (SELECT id FROM "Product" WHERE slug = 'luna-round')`, [replacement]);
  assert.equal(moved.rowCount, 1);
  await checkPrimary(replacement);
  console.log('PASSED served photo hashes and primary photo replacement', files.length);
}

export async function runHostedCatalog(browser: Browser, origin: string, nonce: string, dir: string, sql: Client) {
  const {data, files, digest} = await loadHostedCatalog();
  const soldOut = data.products.filter((_, i) => (i + 1) % 5 === 0).map(p => p.slug).sort();
  assert.equal(soldOut.length, 16);
  const samples = [];
  for (const locale of ['uk', 'en'] as const) {
    const prefix = locale === 'uk' ? '/uk' : '';
    const text = data.translations[locale];
    for (const width of [320, 768, 1440]) for (const theme of ['light', 'dark'] as const) {
      const order = locale === 'en' && width === 1440 && theme === 'dark';
      const page = await browser.newPage({...browserProfile, baseURL: origin, viewport: {width, height: 900},
        colorScheme: theme, hasTouch: width < 1200 || order});
      page.setDefaultTimeout(15000);
      try {
        const errors: string[] = [];
        page.on('request', request => {
          const headers = request.headers();
          if ('next-router-prefetch' in headers || 'next-router-segment-prefetch' in headers) {
            errors.push('Unexpected route prefetch for ' + new URL(request.url()).pathname);
          }
        });
        page.on('pageerror', () => errors.push('page'));
        page.on('response', r => { if (r.request().resourceType() === 'image' && r.status() >= 400) errors.push('image'); });
        const sample = await galleries(page, prefix, text.products['luna-round'].alt, width, theme, dir);
        samples.push(sample);
        console.log('PASSED gallery', JSON.stringify(sample));
        if (width === 1440 && theme === 'light') await checkCameraMatches(page, locale);
        if (order) await purchase(page, 'hosted-' + nonce + '@example.test', sql);
        await checkExampleCards(page, prefix);
        await discovery(page, prefix, text.categories.electronics.slug, soldOut);
        if (order) await checkDelivery(page, sql, files);
        assert.deepEqual(errors, []);
      } finally {await page.close();}
    }
  }
  await writeFile(join(dir, 'hosted.json'), JSON.stringify({digest, browser: browser.version(), samples}, null, 2));
  console.log('PASSED hosted catalog discovery, galleries and order replay', dir);
}
