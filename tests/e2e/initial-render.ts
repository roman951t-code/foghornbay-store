import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import {categories} from '../../prisma/fixtures/demo/catalog.uk.json';

async function checkFirstImage(page: Page, path: string, selector: string) {
  await page.goto(path);
  const photos = page.locator(selector);
  assert.ok(await photos.count() > 1);
  const first = await photos.first().evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    return {src: img.currentSrc, srcset: img.srcset, sizes: img.sizes, loading: img.loading, priority: img.fetchPriority};
  });
  assert.notEqual(first.loading, 'lazy');
  assert.equal(first.priority, 'high');
  await page.waitForFunction(selector => document.querySelector(selector)?.hasAttribute('data-image-pending') === false, selector);
  assert.ok(await photos.first().isVisible());
  assert.ok(await photos.evaluateAll(images => images.slice(1).every(img => img.getAttribute('loading') === 'lazy')));
  const preloads = await page.locator('link[rel=preload][as=image]').evaluateAll(links =>
    links.map(link => [link.getAttribute('imagesrcset'), link.getAttribute('imagesizes'), link.getAttribute('fetchpriority')]));
  assert.deepEqual(preloads, [[first.srcset, first.sizes, first.priority]], path);
  assert.equal(await page.evaluate(src => performance.getEntriesByName(src, 'resource').length, first.src), 1);
  return first.src;
}

async function checkArticle(page: Page, path: string, signIn: string) {
  // Hold the real session lookup until a keyboard reader has opened the server-rendered contents.
  const release = Promise.withResolvers<void>();
  await page.route(path, async route => {
    if (route.request().headers()['next-action']) await release.promise;
    await route.continue();
  });
  try {
    const action = page.waitForRequest(req => new URL(req.url()).pathname === path && !!req.headers()['next-action']);
    await Promise.all([action, page.goto(path)]);
    const paragraph = await page.locator('main article li p').first().elementHandle();
    const summary = page.locator('main article summary');
    await summary.press('Enter');
    await page.locator('main details[open] summary:focus').waitFor();
    release.resolve();
    await page.locator('header').getByRole('button', {name: signIn, exact: true}).waitFor();
    assert.ok(await paragraph.evaluate(node => node.isConnected), path);
    assert.ok(await page.locator('main details[open] summary:focus').isVisible(), path);
    await page.locator('header .header-cart').click();
    await page.locator('[data-cart-empty]').waitFor();
    assert.equal(await page.getByRole('dialog').locator('.cart-refresh, a[href$="/cart"]').count(), 0);
    const heading = page.getByRole('dialog').getByRole('heading').first();
    assert.ok(await heading.evaluate(node => getComputedStyle(node, '::before').width === '4px'));
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({state: 'hidden'});
  } finally {
    release.resolve();
    await page.unroute(path);
  }
}

export async function checkInitialRendering(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({width: 412, height: 823});
  try {
    for (const [prefix, slug, copy] of [['/uk', categories.electronics.slug, uk], ['', 'electronics', en]] as const) {
      await checkArticle(page, prefix + '/faq', copy.Auth.signin);
      const src = await checkFirstImage(page, prefix || '/', '.home-promo img');
      const card = page.locator('.product-rail .card-photo img').first();
      const photo = await card.evaluate((img: HTMLImageElement) => ({
        sizes: img.sizes, loading: img.loading, priority: img.fetchPriority,
        animation: getComputedStyle(img).animationName
      }));
      assert.ok(photo.sizes.startsWith('auto,'));
      assert.equal(photo.loading, 'lazy');
      assert.notEqual(photo.priority, 'high');
      assert.equal(photo.animation, 'none');
      const lastRail = page.locator('.product-rail[aria-labelledby^="collection-"]').last();
      // Streamed markup can be attached in a hidden buffer before React reveals it.
      await lastRail.locator('.rail-heading button').first().waitFor({state: 'visible'});
      if (await lastRail.evaluate(el => el.getBoundingClientRect().top > innerHeight + 600)) {
        assert.equal(await lastRail.locator('.card-photo img').count(), 0);
      }
      await lastRail.locator('h2 a').focus();
      await lastRail.locator('.card-photo img').first().waitFor({state: 'attached'});
      for (const accept of ['image/avif', 'image/webp']) {
        const image = await page.request.get(src, {headers: {accept}});
        assert.equal(image.status(), 200);
        assert.equal(image.headers()['content-type'], accept);
      }
      await checkFirstImage(page, prefix + '/c/' + encodeURIComponent(slug), 'main nav li img');
      const tiles = page.locator('main nav li a:has(img)');
      assert.ok(await tiles.evaluateAll(links => links.length > 1 && links.every(link => {
        const title = link.querySelector('.font-semibold')!;
        const button = link.querySelector('.store-button')!;
        return getComputedStyle(title).fontSize === '16px' && getComputedStyle(button).borderTopWidth === '1px' &&
          !button.classList.contains('bg-primary') && button.scrollWidth <= button.clientWidth + 1;
      })));
    }
  } finally {await page.setViewportSize(size);}
}
