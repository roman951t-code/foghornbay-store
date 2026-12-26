import assert from 'node:assert/strict';
import {checkCardFonts, checkTypography} from './typography';
import {join} from 'node:path';
import type {Client} from 'pg';
import type {Locator, Page} from 'playwright-core';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';

const widths = [320, 359, 390, 512, 513, 535, 536, 537, 623, 624, 625, 767, 768, 769, 959, 960, 961, 1199, 1200, 1201, 1265, 1440, 1536];
const sku = 'FB-ARS-SLV';

async function compareLayout(page: Page, panel: 'about' | 'specifications', width: number) {
  await page.setViewportSize({width, height: 900});
  if (width === 320 || width === 1265) await checkTypography(page);
  const actual = await page.locator('#' + panel + ':visible').evaluate((root, tab) => {
    const tabs = [...document.querySelectorAll<HTMLElement>('.product-tabs button')].filter(el => el.offsetWidth);
    const bounds = root.getBoundingClientRect();
    const trail = document.querySelector('.catalog-path')!;
    const row = document.querySelector('.product-tabs')!.getBoundingClientRect();
    const fits = Math.abs(row.top - trail.getBoundingClientRect().bottom - 40) < 1 &&
      trail.scrollWidth <= trail.clientWidth && document.documentElement.scrollWidth <= innerWidth &&
      tabs.length === 3 && tabs.every((el, index) => {
        const rect = el.getBoundingClientRect();
        return Math.abs(rect.left - (row.left + index * row.width / 3)) < 1 && Math.abs(rect.width - row.width / 3) < 1 &&
          rect.top === row.top && rect.height >= 44 && el.scrollWidth <= el.clientWidth + 1;
      });
    if (tab === 'specifications') {
      const list = root.querySelector('.detail-specs')!.getBoundingClientRect();
      const rows = [...root.querySelectorAll('.detail-spec-row')];
      return fits && Math.abs(list.width - bounds.width) < 1 && rows.length > 0 && rows.every(row => {
        const term = row.querySelector('dt')!;
        const value = row.querySelector('dd')!;
        const label = term.getBoundingClientRect();
        const content = value.getBoundingClientRect();
        const style = getComputedStyle(term);
        const aligned = innerWidth < 400 ? content.left === label.left && content.top >= label.bottom + 3 :
          content.left >= label.right + (innerWidth < 768 ? 11 : 15);
        return style.fontWeight === '600' && term.scrollWidth <= term.clientWidth && value.scrollWidth <= value.clientWidth &&
          aligned && content.right <= list.right &&
          (innerWidth < 768 || (label.width === 240 && label.height <= parseFloat(style.lineHeight) + 1));
      });
    }
    const [gallery, photo, offer, thumb] = ['.detail-gallery', '.detail-stage', '.detail-offer', '.detail-thumbs img']
      .map(sel => root.querySelector(sel)!.getBoundingClientRect());
    const [payment, returns, delivery] = [...root.querySelectorAll('.detail-services > section')].map(el => el.getBoundingClientRect());
    const servicesFit = returns.top >= payment.bottom && returns.left === payment.left && returns.width === payment.width &&
      (offer.width >= 416 ? delivery.left >= payment.right && Math.abs(delivery.width - payment.width) < 1 &&
        delivery.top === payment.top && delivery.bottom === returns.bottom : delivery.top >= returns.bottom && delivery.left === payment.left);
    return fits && Math.abs(photo.width - photo.height) < 1 && (innerWidth >= 1200
      ? Math.abs(gallery.width - 690) < 1 && Math.abs(offer.left - gallery.right - 32) < 1 && Math.abs(offer.top - gallery.top) < 1
      : offer.top >= gallery.bottom && gallery.width <= 829) &&
      servicesFit && (thumb.width > 0) === (innerWidth >= 536) &&
      [...root.querySelectorAll<HTMLElement>('.detail-purchase, .detail-variants label, .detail-code, .detail-service-row')].every(el =>
        el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= bounds.right + 1);
  }, panel);
  assert.ok(actual, panel + ' layout at ' + width + ' px');
}

async function capture(page: Page, panel: 'about' | 'specifications', path: string) {
  await page.setViewportSize({width: 1265, height: 1500});
  await page.mouse.move(1, 1);
  const clip = await page.evaluate(async tab => {
    await document.fonts.ready;
    const root = document.querySelector('#' + tab)!;
    await Promise.all([...root.querySelectorAll<HTMLImageElement>('.detail-gallery img')].map(image => image.decode()));
    window.scrollTo({top: 0, behavior: 'instant'});
    const first = document.querySelector(tab === 'about' ? '.catalog-path' : '.product-tabs')!.getBoundingClientRect();
    const last = root.querySelector(tab === 'about' ? '.detail-description' : '.detail-specs')!.getBoundingClientRect();
    return {x: 0, y: Math.floor(first.top - 8), width: innerWidth, height: Math.ceil(last.bottom - first.top + 24)};
  }, panel);
  await page.screenshot({path, clip, animations: 'disabled'});
}

async function checkProductDialogs(page: Page, theme: string, artifacts: string) {
  const share = page.locator('.detail-share');
  await share.click();
  const dialog = page.locator('.share-product');
  await dialog.locator('.share-actions button:focus').waitFor();
  for (const width of [320, 390, 640, 1265]) {
    await page.setViewportSize({width, height: 844});
    await checkTypography(page);
    assert.ok(await dialog.locator('textarea').evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1));
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth &&
      [...el.querySelectorAll('button, .product-dialog-heading')].every(node => node.scrollWidth <= node.clientWidth + 1)));
    if (width === 320 || width === 1265) {
      await dialog.screenshot({path: join(artifacts, 'share-' + theme + '-' + width + '.png'), animations: 'disabled'});
    }
  }
  await page.keyboard.press('Escape');
  await share.and(page.locator(':focus')).waitFor();
  await page.setViewportSize({width: 390, height: 844});
  const stage = page.locator('.detail-stage');
  await stage.press('Enter');
  const gallery = page.locator('.gallery-modal');
  await gallery.locator('.gallery-view:focus').waitFor();
  for (const [width, height] of [[390,844], [320,568], [767,900], [768,1024], [959,800], [960,740], [1265,920], [1920,1080]]) {
    await page.setViewportSize({width, height});
    const size = await gallery.evaluate(root => {
      const rect = root.getBoundingClientRect();
      const photo = root.querySelector('.gallery-image')!.getBoundingClientRect();
      return [rect.width, rect.height, rect.y, photo.height].map(Math.round);
    });
    const expectedHeight = Math.min(height - 80, height * .96);
    assert.deepEqual(size, [width < 960 ? width : Math.min(width - 80, 1440), expectedHeight,
      (height - expectedHeight) / 2, Math.min(expectedHeight - (width < 768 ? 16 : 32), height * (width < 768 ? .72 : .84))
    ].map(Math.round), 'Photo dialog at ' + width);
    assert.ok(await gallery.locator('.gallery-body').evaluate(body => body.scrollWidth === body.clientWidth),
      'No horizontal scrolling outside the magnified photo at ' + width);
    if (width === 390 || width === 1265) {
      await gallery.getByRole('img').evaluate(async (image: HTMLImageElement) => {
        // Let Chrome select the responsive source after the viewport change before decoding it.
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await image.decode();
      });
      await page.screenshot({path: join(artifacts, 'gallery-' + theme + '-' + width + '.png'), animations: 'disabled'});
    }
  }
  await page.keyboard.press('Escape');
  await stage.and(page.locator(':focus')).waitFor();
}

async function dragPhoto(page: Page, direction: 'left' | 'right') {
  const photo = page.locator('.gallery-modal').getByRole('img');
  await photo.waitFor();
  const cursor = () => photo.evaluate(el => getComputedStyle(el).cursor);
  const box = (await page.locator('.gallery-viewport').boundingBox())!;
  const y = box.y + box.height / 2;
  const x = direction === 'left' ? .8 : .2;
  await page.mouse.move(box.x + x * box.width, y);
  assert.equal(await cursor(), 'grab');
  await page.mouse.down();
  assert.equal(await cursor(), 'grabbing');
  await page.mouse.move(box.x + (1 - x) * box.width, y, {steps: 8});
  await page.mouse.up();
  assert.equal(await cursor(), 'grab');
}

async function exerciseActions(page: Page) {
  await page.goto('/p/arco-studio?sku=' + sku + '#specifications');
  const spec = page.getByRole('tab', {name: en.ProductDetail.specifications});
  const about = page.getByRole('tab', {name: en.ProductDetail.about});
  await page.locator('#specifications:visible dt').first().waitFor();
  await spec.press('Home');
  await page.waitForURL(url => url.hash === '#about');
  const offer = page.locator('.detail-offer:visible');
  assert.equal(await offer.locator('.detail-variants legend').innerText(), 'Finish');
  assert.equal(await offer.locator('.detail-pricing strong').innerText(), '$99.75');
  assert.equal(await offer.locator('.card-saving').innerText(), '−$14.25');
  await about.press('ArrowRight');
  await page.waitForURL(url => url.hash === '#specifications');
  await page.goBack();
  await offer.waitFor();
  assert.equal(new URL(page.url()).searchParams.get('sku'), sku);

  const heart = offer.locator('.detail-wish');
  const heartColors = () => heart.evaluate(el => [getComputedStyle(el).backgroundColor,
    getComputedStyle(el.querySelector('svg')!).fill, getComputedStyle(el.querySelector('svg')!).stroke]);
  const red = 'rgb(248, 113, 113)';
  const clear = 'rgba(0, 0, 0, 0)';
  await page.mouse.move(0, 0);
  assert.deepEqual(await heartColors(), [clear, 'none', red]);
  await heart.hover();
  assert.deepEqual(await heartColors(), [red, 'none', 'rgb(250, 250, 250)']);
  await heart.click();
  await offer.locator('.detail-wish[aria-pressed=true]').waitFor();
  await page.mouse.move(0, 0);
  assert.deepEqual((await heartColors()).slice(0, 2), [clear, red]);
  await page.reload();
  await offer.locator('.card-wish[aria-pressed=true]').waitFor();
  await offer.locator('label').filter({has: page.locator('[value="FB-ARS-GRA"]')}).click();
  await page.waitForURL(url => url.searchParams.get('sku') === 'FB-ARS-GRA');
  await offer.locator('.detail-code').filter({hasText: 'FB-ARS-GRA'}).waitFor();
  assert.equal(await offer.locator('.detail-pricing strong').innerText(), '$109.00');
  assert.equal(await heart.getAttribute('aria-pressed'), 'true');
  await heart.click();
  await offer.locator('.card-wish[aria-pressed=false]').waitFor();

  // Exercise copy and recovery without accessing the operating system clipboard.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {
      async writeText(value: string) { document.body.dataset.copiedLink = value; }
    }});
  });
  await offer.getByRole('button', {name: en.ProductDetail.share, exact: true}).click();
  const dialog = page.getByRole('dialog');
  const link = dialog.getByRole('textbox', {name: en.ProductDetail.productLink});
  const shared = new URL(await link.inputValue());
  assert.equal(shared.pathname + shared.search + shared.hash, '/p/arco-studio?sku=FB-ARS-GRA');
  await dialog.getByRole('button', {name: en.ProductDetail.copyLink}).click();
  await dialog.getByText(en.ProductDetail.copied, {exact: true}).waitFor();
  assert.equal(await page.locator('body').getAttribute('data-copied-link'), shared.href);
  await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', {configurable: true, value: undefined}); });
  await dialog.getByRole('button', {name: en.ProductDetail.copyLink}).click();
  await dialog.getByText(en.ProductDetail.manualCopy, {exact: true}).waitFor();
  assert.ok(await link.evaluate(el => el instanceof HTMLTextAreaElement && el.selectionStart === 0 && el.selectionEnd === el.value.length));
  await page.keyboard.press('Escape');
  await dialog.waitFor({state: 'hidden'});

  const gallery = page.locator('.detail-gallery:visible');
  const stage = gallery.getByRole('button', {name: en.ProductDetail.zoom});
  await gallery.getByRole('button', {name: en.ProductCard.nextPhoto}).click();
  await gallery.locator('.detail-thumbs button:nth-child(2)[aria-current]').waitFor();
  await stage.press('Home');
  await gallery.locator('.detail-thumbs button:first-child[aria-current]').waitFor();
  await gallery.locator('.detail-thumbs button').nth(1).click();
  await stage.press('Enter');
  await dialog.getByText('2 / 2', {exact: true}).waitFor();
  await dragPhoto(page, 'left');
  await dialog.getByText('1 / 2', {exact: true}).waitFor();
  await dragPhoto(page, 'right');
  await dialog.getByText('2 / 2', {exact: true}).waitFor();
  await dialog.getByRole('button', {name: en.ProductDetail.magnify}).click();
  await dialog.locator('button[aria-pressed=true]').waitFor();
  await dragPhoto(page, 'left');
  assert.ok(await dialog.locator('.gallery-image[tabindex]').evaluate(el => el.scrollLeft > 0));
  await dialog.getByText('2 / 2', {exact: true}).waitFor();
  await dialog.getByRole('button', {name: en.ProductCard.previousPhoto}).click();
  await dialog.getByText('1 / 2', {exact: true}).waitFor();
  const secondThumb = gallery.locator('.detail-thumbs button').nth(1);
  assert.equal(await secondThumb.getAttribute('aria-current'), 'true');
  await page.keyboard.press('Escape');
  await stage.and(page.locator(':focus')).waitFor();
  assert.equal(await secondThumb.getAttribute('aria-current'), 'true');
  await stage.press('Space');
  await dialog.getByText('2 / 2', {exact: true}).waitFor();
  await dialog.getByRole('button', {name: en.ProductCard.nextPhoto}).click();
  await dialog.getByText('1 / 2', {exact: true}).waitFor();
  await page.keyboard.press('Escape');
  await stage.and(page.locator(':focus')).waitFor();
  await offer.locator('.detail-rating').click();
  await page.locator('#reviews:visible').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('sku'), 'FB-ARS-GRA');
  await about.click();
  await gallery.locator('.detail-thumbs button:nth-child(2)[aria-current]').waitFor();
  await spec.click();
  await page.locator('header .language-trigger').click();
  await page.locator('header a[hreflang=uk]').click();
  await page.waitForURL(url => url.pathname === '/uk/p/arco-studio' && url.searchParams.get('sku') === 'FB-ARS-GRA' && url.hash === '#specifications');
  await page.getByRole('tabpanel', {name: uk.ProductDetail.specifications}).waitFor();
  await page.goto('/p/pulse-arc?sku=FB-PAR-IVR');
  await offer.getByText(en.ProductCard.soldOut, {exact: true}).waitFor();
  const similar = offer.getByRole('link', {name: en.ProductDetail.findSimilar, exact: true});
  const category = await page.locator('.catalog-path a').last().getAttribute('href');
  assert.ok(category?.startsWith('/c/'));
  assert.equal(await similar.getAttribute('href'), category + '?inStock=1');
  assert.equal(await offer.locator('button.detail-purchase').count(), 0);
  assert.equal(await page.locator('.detail-gallery:visible .gallery-arrow').count(), 0);
  await offer.locator('label').filter({has: page.locator('input:not([value="FB-PAR-IVR"])')}).first().click();
  await offer.getByRole('button', {name: en.ProductCard.confirm, exact: true}).and(page.locator(':enabled')).waitFor();
  assert.equal(await similar.count(), 0);

  await page.setViewportSize({width: 320, height: 800});
  await page.goto('/uk/p/mint-instant');
  const cameraCategory = await page.locator('.catalog-path a').last().getAttribute('href');
  assert.ok(cameraCategory && cameraCategory.startsWith('/uk/c/'));
  const quickFind = page.locator('.detail-buy-bar').getByRole('link', {name: uk.ProductDetail.findSimilar, exact: true});
  for (const link of [quickFind, offer.getByRole('link', {name: uk.ProductDetail.findSimilar, exact: true})]) {
    assert.equal(await link.getAttribute('href'), cameraCategory + '?inStock=1');
    assert.ok(await link.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
  }
  await quickFind.click();
  await page.waitForURL(url => url.pathname === new URL(cameraCategory, url).pathname && url.search === '?inStock=1');
  await page.locator('.product-grid [data-product="finder-mirror"]').waitFor();
  assert.equal(await page.locator('.product-grid [data-product="mint-instant"]').count(), 0);
  await page.goto('/uk/wishlist?shared=mint-instant');
  const saved = page.locator('[data-product="mint-instant"]');
  const cardFind = saved.getByRole('link', {name: uk.ProductDetail.findSimilar});
  assert.equal(await cardFind.getAttribute('href'), cameraCategory + '?inStock=1');
  assert.equal(await saved.locator('.card-cart-action').count(), 0);
  assert.ok(await saved.locator('.card-wish').isVisible());
  await cardFind.press('Enter');
  await page.locator('.product-grid [data-product="finder-mirror"]').waitFor();

  await page.goto('/p/tick-display');
  const home = '/c/electronics/home-and-desk';
  assert.equal(await page.locator('.catalog-path a').last().getAttribute('href'), home + '/clocks');
  const clockBar = page.locator('.detail-buy-bar').getByRole('link', {name: en.ProductDetail.findSimilar, exact: true});
  assert.equal(await similar.getAttribute('href'), home + '?inStock=1');
  assert.equal(await clockBar.getAttribute('href'), home + '?inStock=1');
  await clockBar.click();
  await page.waitForURL(url => url.pathname === home && url.search === '?inStock=1');
  await page.locator('.product-grid .product-card').first().waitFor();
  assert.equal(await page.locator('.product-grid [data-product="tick-display"]').count(), 0);
}

export async function checkProductDetail(page: Page, _email: string, artifacts: string, sql: Client) {
  const markdown = await sql.query(`INSERT INTO "VariantMarkdown" ("variantId", "basisPoints")
    SELECT id, 1250 FROM "ProductVariant" WHERE sku = $1 RETURNING "variantId"`, [sku]);
  assert.equal(markdown.rowCount, 1);
  try {
    for (const [path, copy] of [['/uk/p/arco-studio', uk], ['/p/arco-studio', en]] as const) {
      await page.goto(path + '?sku=' + sku);
      for (const theme of ['light', 'dark']) {
        const toggle = page.getByRole('button', {name: theme === 'dark' ? copy.Home.switchToDark : copy.Home.switchToLight});
        if (await toggle.isVisible()) await toggle.click();
        await page.locator('html.' + theme).waitFor();
        const trail = page.locator('.catalog-path');
        const url = page.url();
        assert.equal(await trail.locator('[aria-current=page] h1').count(), 1);
        const links = await trail.locator('a').evaluateAll(nodes => nodes.map(node => node.getAttribute('href')));
        assert.ok(links.length && links.every(href => href?.startsWith(path.startsWith('/uk/') ? '/uk/c/' : '/c/')));
        const catalog = trail.locator('.path-catalog');
        assert.ok(await catalog.evaluate(button =>
          getComputedStyle(button.querySelector('svg')!).color === getComputedStyle(button).borderTopColor));
        await catalog.hover();
        assert.equal(await catalog.evaluate(button => getComputedStyle(button).backgroundColor),
          theme === 'light' ? 'rgb(227, 235, 243)' : 'rgb(55, 50, 38)');
        await page.mouse.move(0, 0);
        assert.deepEqual(await trail.evaluate(el => {
          const btn = el.querySelector('button')!;
          const link = getComputedStyle(el.querySelector('a')!);
          return [btn.offsetHeight, getComputedStyle(btn).fontSize, link.fontSize, link.color,
            getComputedStyle(el.querySelector('h1')!).fontWeight, getComputedStyle(el.querySelector('ol')!).gap];
        }), [30, '16px', '16px', theme === 'light' ? 'rgb(32, 34, 45)' : 'rgb(243, 243, 247)', '600', '8px']);
        if (path === '/uk/p/arco-studio') {
          await page.setViewportSize({width: 390, height: 844});
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.screenshot({path: join(artifacts, 'breadcrumbs-' + theme + '.png'), animations: 'disabled',
            clip: {x: 0, y: 0, width: 390, height: 600}});
        }
        await catalog.press('Enter');
        await page.locator('.catalog-modal summary').first().waitFor();
        await page.keyboard.press('Escape');
        await catalog.and(page.locator(':focus')).waitFor();
        assert.equal(page.url(), url);
        await page.setViewportSize({width: 1265, height: 900});
        const tabs = page.locator('.product-tabs');
        for (const [index, panel] of ['specifications', 'reviews', 'about'].entries()) {
          const button = tabs.locator('#tab-' + panel);
          const corner = {position: {x: index + 3, y: 5}};
          await button.hover(corner);
          assert.ok(await button.evaluate(el => getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)'));
          await button.click(corner);
          await page.locator('#' + panel + ':visible').waitFor();
          assert.equal(new URL(page.url()).hash, '#' + panel);
          assert.equal(new URL(page.url()).searchParams.get('sku'), sku);
        }
        for (const panel of ['about', 'specifications'] as const) {
          await page.getByRole('tab', {name: copy.ProductDetail[panel]}).click();
          if (panel === 'about') {
            assert.deepEqual(await page.locator('#about:visible .detail-delivery li').allInnerTexts(), Object.values(copy.Carriers));
          }
          for (const width of widths) await compareLayout(page, panel, width);
          if (path === '/uk/p/arco-studio') await capture(page, panel, join(artifacts, 'detail-' + panel + '-' + theme + '.png'));
          if (panel === 'about' && path === '/uk/p/arco-studio') {
            await checkProductDialogs(page, theme, artifacts);
            const related = page.locator('.product-rail[aria-labelledby=related-title]');
            await page.setViewportSize({width: 1265, height: 920});
            await related.locator('.rail-heading h2').waitFor();
            assert.equal(await related.locator('.card-similar-action').count(), 0);
            await checkTypography(page);
            await checkCardFonts(page, '.product-rail .product-card');
            assert.ok(await related.locator('.product-card').evaluateAll(cards => cards.length > 0 && cards.every(card =>
              card.clientWidth >= 238 && card.clientWidth <= 300 && getComputedStyle(card.querySelector('.card-price')!).fontSize === '20px')));
            await related.screenshot({path: join(artifacts, 'related-' + theme + '.png'), animations: 'disabled'});
          }
        }
      }
    }
    for (const prefix of ['/uk', '']) {
      await page.goto(prefix + '/p/slope-vertical#specifications');
      await page.locator('#specifications:visible').getByText('3200 DPI', {exact: true}).waitFor();
      for (const width of [320, 375, 399, 400, 431, 432, 624, 767, 768, 1265]) await compareLayout(page, 'specifications', width);
    }
    await exerciseActions(page);
  } finally {
    await sql.query('DELETE FROM "VariantMarkdown" WHERE "variantId" = $1', [markdown.rows[0].variantId]);
  }
}

export async function swipePhoto(page: Page, stage: Locator, direction: 'left' | 'right') {
  await stage.waitFor();
  const box = (await stage.boundingBox())!;
  const y = box.y + box.height / 2;
  const x = (fraction: number) => box.x + (direction === 'left' ? fraction : 1 - fraction) * box.width;
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [{x: x(.8), y}]});
    for (const fraction of [.7, .5, .3, .15]) {
      await session.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: [{x: x(fraction), y}]});
    }
    await session.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
  } finally {await session.detach();}
}

export async function swipeGallery(page: Page) {
  const stage = page.locator('.detail-stage:visible');
  await stage.evaluate(el => el.scrollIntoView({block: 'center'}));
  await swipePhoto(page, stage, 'left');
  await page.locator('.detail-thumbs button:nth-child(2)[aria-current]').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
}

export async function checkTouchDetail(page: Page, artifacts: string) {
  await page.setViewportSize({width: 320, height: 800});
  await page.goto('/uk/p/arco-studio?sku=' + sku);
  await swipeGallery(page);
  const stage = page.locator('.detail-stage:visible');
  await stage.tap();
  const modal = page.locator('.gallery-modal');
  await modal.getByText('2 / 2', {exact: true}).waitFor();
  await swipePhoto(page, modal.locator('.gallery-viewport'), 'left');
  await modal.getByText('1 / 2', {exact: true}).waitFor();
  await swipePhoto(page, modal.locator('.gallery-viewport'), 'right');
  await modal.getByText('2 / 2', {exact: true}).waitFor();
  await modal.getByRole('button', {name: uk.ProductDetail.magnify}).tap();
  await modal.locator('.gallery-image[tabindex]').waitFor();
  await swipePhoto(page, modal.locator('.gallery-viewport'), 'left');
  await page.waitForFunction(() => (document.querySelector('.gallery-image[tabindex]')?.scrollLeft ?? 0) > 0);
  await modal.getByText('2 / 2', {exact: true}).waitFor();
  await page.getByRole('dialog').getByRole('button', {name: uk.ProductCard.close, exact: true}).tap();
  await page.locator('.detail-offer h2').evaluate(el => el.scrollIntoView({block: 'start'}));
  const bar = page.locator('.detail-buy-bar:visible');
  async function checkQuickPurchase(label: string) {
    const button = bar.getByRole('button', {name: label, exact: true});
    await button.waitFor();
    assert.ok(await button.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const icon = el.querySelector('svg')!.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(el.lastChild!);
      const row = el.parentElement!;
      return icon.left >= bounds.left + 7 && text.getBoundingClientRect().right <= bounds.right - 7 &&
        text.getClientRects().length === 1 && row.scrollWidth <= row.clientWidth &&
        row.offsetHeight <= parseFloat(getComputedStyle(document.body).paddingBottom);
    }), label + ' must fit the mobile purchase bar');
    assert.equal(await bar.locator('.text-xs').textContent(), sku);
  }
  await bar.locator('.detail-purchase:enabled').tap();
  await page.locator('.detail-offer .detail-purchase[aria-pressed=true]').waitFor();
  await checkQuickPurchase(uk.ProductCard.remove);
  await bar.locator('.detail-purchase').tap();
  await bar.locator('.detail-purchase[aria-pressed=false]').waitFor();
  await checkQuickPurchase(uk.ProductCard.confirm);
  await page.screenshot({path: join(artifacts, 'detail-offer-phone.png'), animations: 'disabled'});
  await page.evaluate(() => window.scrollTo(0, 750));
  const back = page.getByRole('button', {name: uk.Store.backToTop});
  await back.waitFor();
  const arrow = (await back.boundingBox())!;
  assert.equal(arrow.x + arrow.width, 320 - 18);
  assert.equal(arrow.y + arrow.height, 800 - 106);
  assert.ok(arrow.y + arrow.height < (await bar.boundingBox())!.y);
  await back.tap();
  await page.waitForFunction(() => window.scrollY === 0);
  await page.getByRole('tab', {name: uk.ProductDetail.shortSpecifications}).tap({position: {x: 4, y: 5}});
  await page.locator('#specifications:visible').waitFor();
  await page.locator('.product-tabs').evaluate(el => el.scrollIntoView({block: 'start'}));
  await page.screenshot({path: join(artifacts, 'detail-specifications-phone.png'), animations: 'disabled'});
}
