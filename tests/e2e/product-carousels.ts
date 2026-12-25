import assert from 'node:assert/strict';
import {checkCardFonts, checkTypography} from './typography';
import {join} from 'node:path';
import type {Client} from 'pg';
import type {Locator, Page, Request} from 'playwright-core';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import {collections} from '../../prisma/fixtures/demo/taxonomy.json';

const widths = [320, 390, 531, 532, 533, 551, 552, 553, 767, 768, 805, 806, 807,
  1059, 1060, 1061, 1265, 1313, 1314, 1315, 1412, 1440, 1535, 1536, 1537, 1920];
const listening = (page: Page) => page.locator('.product-rail[aria-labelledby="collection-demo-listening-corner"]');

async function layout(page: Page, rail: Locator, width: number) {
  await page.setViewportSize({width, height: 900});
  const actual = await rail.evaluate(root => {
    const [heading, prev, title, track, slide, card, image, cart, wish, photoPrev] = [
      'h2', '.rail-heading button', '.card-title', '.rail > .carousel-viewport', '.rail-slide', '.product-card',
      '.card-photo', '.card-cart-action', '.card-wish', '.photos .carousel-controls button'
    ].map(selector => root.querySelector(selector)!.getBoundingClientRect());
    const gap = parseFloat(getComputedStyle(root.querySelector('.rail-slide')!).paddingInlineStart);
    const priceRowsFit = [...root.querySelectorAll<HTMLElement>('.card-copy, .card-prices, .card-discount, .card-reviews')]
      .every(el => el.scrollWidth <= el.clientWidth + 1);
    return {columns: Math.round((track.width + gap) / slide.width), cardWidth: card.width,
      fits: gap === 8 && document.documentElement.scrollWidth <= innerWidth && priceRowsFit && prev.top < track.top &&
        prev.bottom <= track.top && heading.right <= prev.left && cart.right < wish.left && title.top >= image.bottom - 1 &&
        photoPrev.top > cart.bottom && photoPrev.bottom <= image.bottom,
      aspect: image.width / image.height};
  });
  assert.equal(actual.columns, 1 + [552, 806, 1060, 1314, 1536].filter(n => width >= n).length, String(width));
  assert.ok(actual.fits && (width < 552 || (actual.cardWidth >= 240 && actual.cardWidth <= 300.5)), width + ' ' + JSON.stringify(actual));
  assert.ok(Math.abs(actual.aspect - 240 / 220) < .01);
}

async function snapshot(page: Page, element: Locator, path: string) {
  await element.evaluate(el => el.scrollIntoView({block: 'center'}));
  await page.mouse.move(1, 1);
  await element.evaluate(async el => {
    await document.fonts.ready;
    const visible = [...el.querySelectorAll('img')].filter(image => {
      const rect = image.getBoundingClientRect();
      return rect.left < innerWidth && rect.right > 0 && rect.height > 0;
    });
    await Promise.all(visible.map(image => image.decode()));
  });
  await element.screenshot({path, animations: 'disabled'});
}

async function checkCollectionGrids(page: Page, prefix: string, theme: string, artifacts: string) {
  const grid = page.locator('main .product-grid');
  const promo = page.locator('.product-rail[aria-labelledby="promotional-products"]');
  assert.equal(await page.locator('main .product-rail').first().getAttribute('aria-labelledby'), 'promotional-products');
  const title = prefix ? uk.Directory.promotional : en.Directory.promotional;
  const heading = promo.getByRole('link', {name: title, exact: true});
  const target = prefix + '/catalog?promotional=1&inStock=1';
  assert.equal(await heading.getAttribute('href'), target);
  const slugs = await promo.locator('[data-product]').evaluateAll(cards => cards.map(c => c.getAttribute('data-product')));
  assert.equal(new Set(slugs).size, 10);
  assert.equal(slugs.length, 10);
  if (prefix) await snapshot(page, promo, join(artifacts, 'promotional-' + theme + '.png'));
  if (theme === 'dark') await heading.press('Enter');
  else await heading.click();
  await page.waitForURL(target);
  await grid.waitFor();
  assert.equal(await page.locator('main h1').innerText(), title);
  assert.deepEqual(await grid.locator('[data-product]').evaluateAll(cards =>
    cards.slice(0, 10).map(c => c.getAttribute('data-product'))), slugs);
  assert.equal(await page.locator('.listing-filters .filter-collections a[aria-current=page]').getAttribute('href'), target);
  const next = page.locator('.listing-results a[rel=next]');
  assert.ok((await next.getAttribute('href'))?.includes('promotional=1'));
  await page.goBack();
  await heading.waitFor();

  const headings = page.locator('.product-rail[aria-labelledby^="collection-"] h2 a');
  const collectionsOnHome = page.locator('.product-rail[aria-labelledby^="collection-"]');
  assert.equal(await collectionsOnHome.locator('[data-product="tick-display"], [data-product="mint-instant"]').count(), 0);
  assert.equal(await collectionsOnHome.first().locator('[data-product]').count(), 7);
  const links = await headings.evaluateAll(anchors => anchors.map(a => a.getAttribute('href')));
  assert.deepEqual(links, collections.slice(0, 4).map(c => prefix + '/catalog?collection=' + c.slug));
  for (const [i, link] of links.entries()) {
    const heading = headings.nth(i);
    const title = await heading.innerText();
    if (theme === 'dark') await heading.press('Enter');
    else await heading.click();
    await page.waitForURL(link!);
    await grid.waitFor();
    await checkTypography(page);
    if (i === 0) await checkCardFonts(page, 'main .product-grid .product-card');
    assert.equal(await page.locator('main h1').innerText(), title);
    assert.equal(await page.locator('main .rail').count(), 0);
    const members = await grid.locator('[data-product]').evaluateAll(cards => cards.map(c => c.getAttribute('data-product')));
    if (collections[i].slug === 'demo-desk-essentials') assert.equal(members.at(-1), 'tick-display');
    if (collections[i].slug === 'demo-weekend-bag') assert.equal(members.at(-1), 'mint-instant');
    assert.deepEqual(members.sort(), [...collections[i].productSlugs].sort());
    if (prefix && !i) {
      await page.mouse.move(1, 1);
      await page.evaluate(async () => {
        window.scrollTo({top: 0, behavior: 'instant'});
        await document.fonts.ready;
        await Promise.all([...document.querySelectorAll<HTMLImageElement>('.product-grid img')]
          .filter(img => img.getBoundingClientRect().top < innerHeight).map(img => img.decode()));
      });
      await page.screenshot({path: join(artifacts, 'collection-grid-' + theme + '.png'), animations: 'disabled'});
    }
    await page.goBack();
    await heading.waitFor();
  }
}

export async function checkProductRails(page: Page, _email: string, artifacts: string, sql: Client) {
  // The demo has no markdowns. Give one SKU a discount in this run's disposable database.
  const discount = await sql.query(`INSERT INTO "VariantMarkdown" ("variantId", "basisPoints")
    SELECT id, 2000 FROM "ProductVariant" WHERE sku = 'FB-ARS-GRA' RETURNING "variantId"`);
  assert.equal(discount.rowCount, 1);
  await page.goto('/catalog?collection=demo-desk-essentials');
  const direct = page.locator('main .product-grid [data-product="deskbeam"] .card-cart-action:enabled');
  const cartShape = await direct.locator('svg').innerHTML();
  for (const added of [true, false]) {
    await direct.click();
    await direct.and(page.locator('[aria-pressed=' + added + ']:enabled')).waitFor();
    assert.equal(await direct.locator('svg').innerHTML(), cartShape);
    await direct.hover();
    assert.equal(await direct.locator('.card-action-caption').innerText(), added ? en.ProductCard.remove : en.ProductCard.confirm);
  }
  const rail = listening(page);
  const card = rail.locator('[data-product="arco-studio"]');
  const cart = card.locator('.card-cart-action');
  const heart = card.locator('.card-wish');
  await page.goto('/uk');
  await card.locator('.card-saving').waitFor();
  await cart.click();
  const dialog = page.getByRole('dialog');
  assert.ok(await dialog.locator('.variant-submit').isDisabled());
  await dialog.locator('input[name=sku]').first().check();
  await dialog.getByRole('button', {name: uk.ProductCard.confirm, exact: true}).click();
  await dialog.waitFor({state: 'hidden'});
  await page.mouse.move(1, 1);
  await cart.and(page.locator('[aria-pressed=true]')).waitFor();
  assert.deepEqual(await cart.evaluate(button => {
    const icon = button.querySelector('svg')!.getBoundingClientRect();
    return [button.clientWidth, button.clientHeight, icon.width, icon.height];
  }), [36, 36, 20, 20]);
  assert.equal(await card.locator('.card-notice').count(), 0);
  const caption = cart.locator('.card-action-caption');
  assert.ok(await caption.isHidden());
  await cart.hover();
  await caption.waitFor();
  assert.equal(await caption.innerText(), uk.ProductCard.remove);
  assert.equal(await cart.locator('svg').innerHTML(), cartShape);
  await page.mouse.move(1, 1);
  await caption.waitFor({state: 'hidden'});
  const wishCaption = heart.locator('.card-action-caption');
  await heart.hover();
  await wishCaption.waitFor();
  assert.equal(await wishCaption.innerText(), uk.ProductCard.saveHint);
  assert.ok(await wishCaption.evaluate(tip => {
    const card = tip.closest('article')!.getBoundingClientRect();
    const bounds = tip.getBoundingClientRect();
    return bounds.left >= card.left && bounds.right <= card.right;
  }));
  assert.ok(await caption.isHidden());
  await heart.click();
  await heart.and(page.locator('[aria-pressed=true]')).waitFor();
  assert.equal(await wishCaption.innerText(), uk.ProductCard.unsaveHint);
  await page.reload();
  for (const [locale, copy] of [['uk', uk], ['en', en]] as const) {
    await page.goto(locale === 'uk' ? '/uk' : '/');
    for (const theme of ['light', 'dark']) {
      const toggle = page.getByRole('button', {name: theme === 'dark' ? copy.Home.switchToDark : copy.Home.switchToLight});
      if (await toggle.isVisible()) await toggle.click();
      await page.locator('html.' + theme).waitFor();
      await cart.and(page.locator('[aria-pressed=true]')).waitFor();
      await heart.and(page.locator('[aria-pressed=true]')).waitFor();
      assert.equal(await cart.locator('svg').innerHTML(), cartShape);
      assert.equal(await caption.textContent(), copy.ProductCard.remove);
      await checkCardFonts(page, '.product-rail .product-card');
      await cart.press('Enter');
      await dialog.locator('[name=sku]').first().check();
      await dialog.locator('[name=sku]').first().press('ArrowDown');
      const selected = dialog.locator('.variant-option:has(:checked)');
      assert.equal(await selected.evaluate(el => getComputedStyle(el).backgroundColor),
        theme === 'light' ? 'rgb(227, 235, 243)' : 'rgb(53, 48, 42)');
      assert.ok(await selected.evaluate(el => {
        const control = getComputedStyle(el.querySelector('input')!);
        return el.matches(':has(:focus-visible)') && getComputedStyle(el).outlineStyle === 'solid' &&
          getComputedStyle(el).borderColor === 'rgba(0, 0, 0, 0)' && control.outlineStyle === 'none' &&
          control.appearance === 'none' && control.backgroundImage.startsWith('radial-gradient');
      }));
      await dialog.getByRole('button', {name: copy.ProductCard.confirm, exact: true}).waitFor();
      await selected.click();
      await checkTypography(page);
      for (const width of [320, 390, 639, 640, 768, 1265]) {
        await page.setViewportSize({width, height: 900});
        assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth &&
          [...el.querySelectorAll('.variant-option, .variant-name, .variant-price, button')].every(node =>
            node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth)),
        [locale, theme, width, 'variant picker'].join(' '));
        if (locale === 'uk' && (width === 320 || width === 1265)) {
          await dialog.screenshot({path: join(artifacts, 'variant-' + theme + '-' + width + '.png'), animations: 'disabled'});
        }
      }
      await dialog.locator('[name=sku]').first().check();
      await page.keyboard.press('Escape');
      await cart.and(page.locator(':focus')).waitFor();
      assert.ok(await caption.isHidden());
      assert.deepEqual(await card.locator('.card-cart-action, .card-wish').evaluateAll(buttons =>
        buttons.map(button => [getComputedStyle(button).backgroundColor, getComputedStyle(button.querySelector('svg')!).fill])),
        [['rgb(22, 163, 74)', 'none'], ['rgb(239, 68, 68)', 'none']]);
      for (const width of widths) await layout(page, rail, width);
      await page.setViewportSize({width: 1265, height: 920});
      const next = rail.getByRole('button', {name: copy.ProductCard.nextProduct, exact: true});
      const previous = rail.getByRole('button', {name: copy.ProductCard.previousProduct, exact: true});
      const position = rail.locator('.rail-heading [aria-live]');
      // Every item can now lead a full row, even after a six-to-four column resize.
      const initial = '1 / ' + await rail.locator('.rail-slide').count();
      await position.filter({hasText: initial}).waitFor();
      await next.click();
      await position.filter({hasText: /^2\D/}).waitFor();
      await previous.click();
      const viewport = rail.locator('.rail > .carousel-viewport');
      await viewport.press('End');
      await next.click();
      await position.filter({hasText: initial}).waitFor();
      const photoStatus = card.locator('.photos [aria-live]');
      const photoInitial = await photoStatus.innerText();
      await card.getByRole('button', {name: copy.ProductCard.nextPhoto}).click();
      assert.notEqual(await photoStatus.innerText(), photoInitial);
      assert.equal(await position.innerText(), initial);
      await card.locator('.photos > .carousel-viewport').press('Home');
      await photoStatus.filter({hasText: photoInitial}).waitFor();
      if (locale === 'uk') {
        await snapshot(page, rail, join(artifacts, 'product-rail-' + theme + '.png'));
        await snapshot(page, card, join(artifacts, 'product-card-' + theme + '.png'));
      } else if (theme === 'dark') {
        await snapshot(page, card, join(artifacts, 'product-card-usd.png'));
      }
      await checkCollectionGrids(page, locale === 'uk' ? '/uk' : '', theme, artifacts);
    }
  }
  await heart.click();
  await cart.click();
  await dialog.getByRole('button', {name: en.ProductCard.remove, exact: true}).click();
  await dialog.waitFor({state: 'hidden'});
  await page.reload();
  await cart.and(page.locator('[aria-pressed=false]:enabled')).waitFor();
  await heart.and(page.locator('[aria-pressed=false]:enabled')).waitFor();
  assert.equal(await cart.locator('svg').innerHTML(), cartShape);
  assert.equal(await caption.textContent(), en.ProductCard.confirm);
  await sql.query('DELETE FROM "VariantMarkdown" WHERE "variantId" = $1', [discount.rows[0].variantId]);

  const desk = collections[0];
  await page.goto('/catalog?collection=' + desk.slug + '&perPage=2');
  const filters = page.locator('.listing-filters:visible');
  const selected = filters.locator('.filter-collections a[aria-current=page]');
  assert.equal(await selected.getAttribute('href'), '/catalog?collection=' + desk.slug);
  await filters.locator('[name=sort][value=price-asc]').check();
  await page.waitForURL(url => url.searchParams.get('sort') === 'price-asc');
  await filters.locator('[name=inStock][value="1"]').check();
  await page.waitForURL(url => url.searchParams.get('inStock') === '1');
  await page.locator('main a[rel=next]').click();
  await page.waitForURL(url => url.searchParams.get('page') === '2');
  const query = new URL(page.url()).searchParams;
  assert.deepEqual([query.get('collection'), query.get('sort'), query.get('inStock')], [desk.slug, 'price-asc', '1']);
  const cards = await page.locator('main .product-grid [data-product]').evaluateAll(items => items.map(c => c.getAttribute('data-product')));
  assert.equal(cards.length, 2);
  assert.ok(cards.every(slug => slug && desk.productSlugs.includes(slug)));
}

// Measure the slide leaving the viewport, since the track itself can reset its transform off screen.
async function checkLoop(carousel: Locator) {
  const result = await carousel.evaluate(async root => {
    const track = root.querySelector(':scope > .carousel-viewport > .carousel-track')!;
    const buttons = root.querySelectorAll<HTMLButtonElement>(':scope > .carousel-controls button, :scope > .rail-heading button');
    const outcomes = [];
    for (const direction of [-1, 1]) {
      const leaving = (direction < 0 ? track.firstElementChild : track.lastElementChild)!;
      const arriving = (direction < 0 ? track.lastElementChild : track.firstElementChild)!;
      const {left, width} = leaving.getBoundingClientRect();
      buttons[direction < 0 ? 0 : 1].click();
      const deadline = performance.now() + 3000;
      let moving = false;
      do {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const offset = direction * (left - leaving.getBoundingClientRect().left) / width;
        if (offset > .05 && offset < .95) moving = true;
      } while (Math.abs(arriving.getBoundingClientRect().left - left) > .5 && performance.now() < deadline);
      outcomes.push(moving && Math.abs(arriving.getBoundingClientRect().left - left) <= .5);
    }
    return outcomes;
  });
  assert.deepEqual(result, [true, true], 'First and last slides move one step in both directions');
}

async function checkCarouselMotion(page: Page) {
  const speculative: string[] = [];
  const trackProduct = (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path.startsWith('/p/')) speculative.push(path);
  };
  page.on('request', trackProduct);
  await page.emulateMedia({reducedMotion: 'no-preference'});
  try {
    await page.goto('/');
    const rail = listening(page);
    const photos = rail.locator('[data-product="arco-studio"] .photos');
    await rail.locator('.rail-heading button').first().waitFor();
    if (await rail.evaluate(node => node.getBoundingClientRect().top > innerHeight + 480)) {
      assert.equal(await photos.locator('button').count(), 0);
      assert.ok(await photos.locator('.card-photo').count() > 1);
    }
    await rail.scrollIntoViewIfNeeded();
    await photos.locator('button').first().waitFor();
    assert.equal(await photos.locator('img').count(), 1);
    await photos.locator('.carousel-viewport').focus();
    await photos.locator('.card-photo').nth(1).locator('img').waitFor({state: 'attached'});
    const card = rail.locator('[data-product="arco-studio"]');
    for (const link of ['.card-title a', '.card-reviews a']) {
      await card.locator(link).hover();
      await card.locator(link).focus();
    }
    await checkLoop(photos);
    await checkLoop(rail.locator('.rail'));
    await rail.locator('.rail-heading [aria-live]').filter({hasText: /^1\D/}).waitFor();
    assert.deepEqual(speculative, [], 'Product cards only navigate on activation');
  } finally {
    page.off('request', trackProduct);
    await page.emulateMedia({reducedMotion: 'reduce'});
  }
}

export async function checkTouchRail(page: Page, artifacts: string) {
  await page.setViewportSize({width: 320, height: 740});
  await checkCarouselMotion(page);
  await page.goto('/');
  const promo = page.locator('.product-rail[aria-labelledby="promotional-products"]');
  await promo.locator('.rail-heading button').last().tap();
  await promo.locator('.rail-heading [aria-live]').filter({hasText: /^2\D/}).waitFor();
  assert.ok(await promo.locator('h2').evaluate(el =>
    el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= el.nextElementSibling!.getBoundingClientRect().left));
  const rail = listening(page);
  await rail.locator('.rail-heading button').last().tap();
  await rail.locator('.rail-heading [aria-live]').filter({hasText: /^2\D/}).waitFor();
  await rail.locator('.rail-heading button').first().tap();
  const card = rail.locator('[data-product="arco-studio"]');
  const controls = card.locator('.card-control');
  await card.evaluate(el => el.scrollIntoView({block: 'center', behavior: 'instant'}));
  assert.ok(await controls.evaluateAll(buttons => buttons.every(b => {
    const r = b.getBoundingClientRect();
    if (b.closest('.photos')) return r.width >= 44 && r.height >= 44;
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    // Probe the full touch target around the smaller visible circle.
    const icon = getComputedStyle(b.querySelector('svg')!);
    const size = b.matches('.card-cart-action') ? '20px' : '22px';
    return r.width === 36 && r.height === 36 && icon.width === size && icon.height === size &&
      [[-21, 0], [21, 0], [0, -21], [0, 21]].every(([dx, dy]) => b.contains(document.elementFromPoint(x + dx, y + dy)));
  })));
  await card.locator('.photos .carousel-controls button').last().tap();
  await card.locator('.photos [aria-live]').filter({hasText: /^2\D/}).waitFor();
  await card.locator('.card-photo').nth(1).locator('img').evaluate((img: HTMLImageElement) => img.decode());
  await snapshot(page, rail, join(artifacts, 'product-rail-mobile.png'));
  const cart = card.locator('.card-cart-action');
  await cart.tap();
  await page.locator('.variant-option').last().tap();
  assert.equal(await page.locator('.variant-option input:checked').count(), 1);
  await page.keyboard.press('Escape');
  await page.locator('.variant-picker').waitFor({state: 'hidden'});
  assert.ok(await cart.locator('.card-action-caption').isHidden());
  await rail.locator('h2 a').tap();
  await page.waitForURL('/catalog?collection=demo-listening-corner');
  await page.locator('main .product-grid [data-product="arco-studio"]').waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}
