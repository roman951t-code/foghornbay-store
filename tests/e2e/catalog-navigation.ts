import assert from 'node:assert/strict';
import {checkTypography} from './typography';
import {checkHeaderHover} from './header';
import {join} from 'node:path';
import type {Locator, Page} from 'playwright-core';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import {promotions} from '../../prisma/fixtures/demo/taxonomy.json';
import type {CatalogBranch} from '../../src/lib/catalog-query';

const widths = [320, 375, 535, 536, 537, 767, 768, 769, 959, 960, 961, 1199, 1200, 1201, 1279, 1280, 1281, 1535, 1536, 1537, 1920];

async function checkOpenBranch(summary: Locator) {
  assert.ok(await summary.evaluate(el => {
    const style = getComputedStyle(el);
    return el.matches('details[open] > summary') && style.boxShadow === 'none' && style.outlineStyle === 'none';
  }), 'Expanded categories only show an outline during keyboard focus');
}

async function checkWidths(page: Page, container: Locator, label: string) {
  for (const width of widths) {
    await page.setViewportSize({width, height: width === 767 ? 360 : 800});
    if (width === 320 || width === 768 || width === 1920) await checkTypography(page);
    const issues = await container.evaluate(root => {
      const problems: string[] = [];
      if (document.documentElement.scrollWidth > innerWidth) problems.push('viewport');
      for (const node of root.querySelectorAll<HTMLElement>(
        'button, .store-button, .catalog-body, .catalog-footer, .catalog-name, .department-groups, .catalog-group, .department-trigger span'
      )) {
        if (!node.getClientRects().length || node.closest('details:not([open]) .catalog-expanded')) continue;
        if (node.scrollWidth > node.clientWidth + 1 ||
          (node.matches('button, .store-button') && getComputedStyle(node).whiteSpace !== 'nowrap')) {
          problems.push(node.className || node.textContent || 'overflow');
        }
      }
      const body = root.querySelector('.catalog-body');
      if (body && (body.clientHeight < 80 || getComputedStyle(body).overflowY !== 'auto' ||
        root.getBoundingClientRect().bottom > innerHeight)) problems.push('dialog scroll');
      return problems;
    });
    assert.deepEqual(issues, [], label + ' at ' + width);
  }
}

async function capture(container: Locator, path: string) {
  await container.evaluate(async root => {
    await document.fonts.ready;
    // Chromium can return rectangles for lazy images inside closed details.
    const images = [...root.querySelectorAll('img')].filter(image => image.getClientRects().length &&
      !image.closest('details:not([open]) .catalog-expanded') && image.getBoundingClientRect().top < innerHeight);
    await Promise.all(images.map(image => image.decode()));
  });
  await container.screenshot({path, animations: 'disabled'});
}

async function destinations(scope: Locator, department: CatalogBranch, prefix: string) {
  const expected = [department.href];
  const pending = [...department.children];
  for (const node of pending) {
    expected.push(node.href);
    pending.push(...node.children);
  }
  for (const group of department.children) expected.push(...group.products.map(product => product.href));
  const actual = await scope.locator('a').evaluateAll(links => links.map(link => decodeURI(link.getAttribute('href')!)));
  for (const href of expected) assert.ok(actual.includes(prefix + decodeURI(href)), 'Missing destination ' + href);
}

async function checkPromotions(page: Page, prefix: string, theme: string, artifacts: string) {
  const promo = page.locator('.home-promotions');
  const links = await promo.locator('.home-promo a').evaluateAll(items => items.map(item => item.getAttribute('href')));
  assert.deepEqual(links, promotions.map(p => prefix + '/catalog?collection=' + p.collection));
  assert.ok(await promo.evaluate(el => getComputedStyle(el).userSelect === 'none' &&
    [...el.querySelectorAll<HTMLImageElement | HTMLAnchorElement>('.home-promo img, .home-promo a')]
      .every(node => !node.draggable)), 'Swiping a promotion must not select text or drag links and photos');
  for (const width of [320, 689, 690, 691, 767, 768, 769, 1099, 1100, 1101, 1439, 1440, 1441, 1564, 1920]) {
    await page.setViewportSize({width, height: 900});
    await checkTypography(page);
    const expected = width >= 1440 ? 3 : width >= 1100 || (width >= 690 && width < 768) ? 2 : 1;
    const layout = await promo.evaluate(el => {
      const viewport = el.querySelector('.carousel-viewport')!.getBoundingClientRect();
      const gap = parseFloat(getComputedStyle(el.querySelector('.home-promo-slide')!).paddingInlineStart);
      const cards = [...el.querySelectorAll<HTMLElement>('.home-promo')];
      const columns = (viewport.width + gap) / (cards[0].getBoundingClientRect().width + gap);
      const fits = cards.every(card => {
        const link = card.querySelector('a')!;
        return link.getBoundingClientRect().right <= card.getBoundingClientRect().right &&
          link.scrollWidth <= link.clientWidth + 1 && getComputedStyle(link).whiteSpace === 'nowrap';
      });
      return {columns, fits: fits && document.documentElement.scrollWidth <= innerWidth};
    });
    assert.ok(layout.fits && Math.abs(layout.columns - expected) < .01, width + ' ' + JSON.stringify(layout));
  }
  const viewport = promo.locator('.carousel-viewport');
  const position = promo.locator('.home-promo-controls [aria-live]');
  const first = position.filter({hasText: '1 / ' + links.length});
  const last = position.filter({hasText: links.length + ' / ' + links.length});
  await first.waitFor();
  if (prefix) await capture(page.locator('.home-catalog'), join(artifacts, 'home-promos-' + theme + '.png'));
  await viewport.press('End');
  await last.waitFor();
  await promo.locator('.home-promo').last().locator('img').evaluate((image: HTMLImageElement) => image.decode());
  await viewport.press('Home');
  await first.waitFor();
  await viewport.press('ArrowLeft');
  await last.waitFor();
  const seam = await promo.evaluate(root => {
    const cards = root.querySelectorAll('.home-promo');
    return cards[0].getBoundingClientRect().left - cards[cards.length - 1].getBoundingClientRect().right;
  });
  assert.ok(Math.abs(seam - 10) < 1, 'Keep a full card gap across the loop');
  await viewport.press('ArrowRight');
  await first.waitFor();
}

async function checkBackToTop(page: Page, label: string, theme: string, artifacts: string, keyboard: boolean) {
  const button = page.getByRole('button', {name: label, exact: true});
  const url = page.url();
  const dark = theme === 'dark';
  const width = keyboard ? 767 : 1440;
  await page.setViewportSize({width, height: 900});
  await page.mouse.move(0, 0);
  if (!keyboard) await page.emulateMedia({reducedMotion: 'no-preference'});
  await page.evaluate(() => window.scrollTo(0, 640));
  await page.waitForFunction(() => window.scrollY === 640);
  await page.locator('.back-to-top:disabled').waitFor({state: 'attached'});
  assert.equal(await button.count(), 0);
  await page.evaluate(() => window.scrollTo(0, 641));
  await button.waitFor();
  const actual = await button.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return [rect.width, rect.height, innerWidth - rect.right, innerHeight - rect.bottom,
      el.querySelector('svg')!.getBoundingClientRect().width, style.color, style.backgroundColor, style.borderTopColor];
  });
  assert.deepEqual(actual, [44, 44, keyboard ? 18 : 26, keyboard ? 106 : 74, 20,
    dark ? 'rgb(250, 250, 250)' : 'rgb(9, 9, 11)', dark ? 'rgb(31, 32, 44)' : 'rgb(244, 246, 248)',
    dark ? 'rgb(212, 212, 216)' : 'rgb(82, 82, 91)']);
  if (keyboard) {
    await button.press('Enter');
  } else {
    await button.screenshot({path: join(artifacts, 'back-to-top-' + theme + '.png'), animations: 'disabled'});
    await button.hover();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.back-to-top')!).transform === 'matrix(1, 0, 0, 1, 0, -1)');
    assert.equal(await button.evaluate(el => getComputedStyle(el).backgroundColor), dark ? 'rgb(39, 39, 42)' : 'rgb(234, 236, 238)');
    await button.click();
  }
  await page.waitForFunction(() => window.scrollY === 0 && document.activeElement?.id === 'store-header');
  await button.waitFor({state: 'hidden'});
  assert.equal(page.url(), url);
  if (!keyboard) await page.emulateMedia({reducedMotion: 'reduce'});
}

export async function compareCatalog(page: Page, artifacts: string) {
  const home = page.locator('.home-catalog');
  const first = home.locator('.department-trigger').first();
  const panel = home.locator('.department-panel');
  const trigger = home.locator('.department-catalog');
  let homeReads = 0;
  const watchTree = (request: import('playwright-core').Request) => {
    if (new URL(request.url()).pathname === '/api/catalog/tree') homeReads++;
  };
  page.on('request', watchTree);
  const dialog = page.locator('.catalog-modal');
  const rows = dialog.locator('summary');
  for (const [locale, copy] of [['uk', uk], ['en', en]] as const) {
    const prefix = locale === 'uk' ? '/uk' : '';
    await page.goto(prefix || '/');
    await page.locator('header').getByRole('button', {name: copy.Auth.signin, exact: true}).waitFor();
    assert.equal(await page.title(), copy.Home.browserTitle + ' | FOGHORNBAY');
    for (const [rel, href] of [['icon', '/favicon.svg'], ['apple-touch-icon', '/apple-touch-icon.png']]) {
      await page.locator('link[rel="' + rel + '"][href="' + href + '"]').first().waitFor({state: 'attached'});
      assert.equal((await page.request.get(href)).status(), 200);
    }
    const [root]: CatalogBranch[] = await (await page.request.get('/api/catalog/tree?locale=' + locale)).json();
    assert.ok(root.children.length >= 9);
    assert.equal(await home.locator('.department-trigger').count(), root.children.length);
    const audio = root.children[0];
    assert.ok(audio.children.some(node => node.children.length > 0));
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({width: 1265, height: 920});
      const toggle = page.getByRole('button', {name: theme === 'dark' ? copy.Home.switchToDark : copy.Home.switchToLight});
      if (await toggle.isVisible()) await toggle.click();
      await page.locator('html.' + theme).waitFor();
      await checkHeaderHover(page);
      await checkBackToTop(page, copy.Store.backToTop, theme, artifacts, locale === 'uk');
      await checkPromotions(page, prefix, theme, artifacts);
      await page.setViewportSize({width: 1265, height: 920});
      assert.ok(await first.evaluate(el => {
        const style = getComputedStyle(el);
        return style.fontWeight === '600' && style.fontSize === '16px' && style.fontFamily.includes('Open Sans');
      }));
      await first.hover();
      await panel.locator('.catalog-group-title').first().hover();
      await home.locator('.department-promotions[inert]').waitFor({state: 'attached'});
      await destinations(panel, audio, prefix);
      await first.hover();
      const groups = panel.locator('.department-groups');
      const spacing = await groups.evaluate(el => {
        const product = getComputedStyle(el.querySelector('.catalog-examples a')!);
        const photo = el.querySelector('.catalog-group-title .catalog-photo')!.getBoundingClientRect();
        return {
          photo: [Math.round(photo.width), Math.round(photo.height)],
          linkSize: getComputedStyle(el.querySelector('.catalog-group-title')!).fontSize,
          countSize: getComputedStyle(el.querySelector('.catalog-group-actions .catalog-total')!).fontSize,
          linkColor: getComputedStyle(el.querySelector('.catalog-group-title')!).color,
          inset: parseFloat(getComputedStyle(el).paddingLeft),
          padding: Math.min(parseFloat(product.paddingTop), parseFloat(product.paddingBottom)),
          groups: parseFloat(getComputedStyle(el.querySelector('.catalog-groups')!).rowGap),
          nested: parseFloat(getComputedStyle(el.querySelector('.catalog-descendants')!).rowGap),
          overflow: el.scrollHeight - el.clientHeight
        };
      });
      assert.equal(spacing.linkSize, '16px');
      assert.equal(spacing.countSize, '14px');
      assert.equal(spacing.linkColor, theme === 'light' ? 'rgb(29, 69, 111)' : 'rgb(245, 206, 72)');
      assert.deepEqual(spacing.photo, [123, 78]);
      assert.ok(spacing.inset >= 18 && spacing.padding >= 4 && spacing.groups === 16 && spacing.nested >= 8 && spacing.overflow <= 1,
        locale + ' ' + theme + ' ' + JSON.stringify(spacing));
      if (locale === 'uk') await capture(home, join(artifacts, 'home-catalog-' + theme + '.png'));
      await page.mouse.move(1, 1);
      await panel.waitFor({state: 'hidden'});
      await first.focus();
      await panel.waitFor();
      await checkWidths(page, home, [locale, theme, 'home'].join(' '));
      await panel.locator('.catalog-descendants a').first().focus();
      await page.keyboard.press('Escape');
      await first.and(page.locator(':focus')).waitFor();
      await panel.waitFor({state: 'hidden'});
      const last = home.locator('.department-trigger').last();
      await last.focus();
      await panel.locator('.catalog-examples a').first().waitFor();
      await destinations(panel, root.children.at(-1)!, prefix);
      await page.keyboard.press('Escape');
      await last.and(page.locator(':focus')).waitFor();

      await page.setViewportSize({width: 1280, height: 1264});
      await trigger.press('Enter');
      await rows.nth(2).click();
      await page.mouse.move(1, 1);
      await checkOpenBranch(rows.nth(2));
      assert.equal(await rows.count(), root.children.length);
      assert.equal(await dialog.locator('.catalog-footer a').count(), 2);
      if (locale === 'uk') await capture(dialog, join(artifacts, 'catalog-modal-' + theme + '.png'));
      await rows.first().press('Enter');
      assert.equal(await dialog.locator('details[open]').count(), 2);
      assert.ok(await rows.first().evaluate(el => el.matches(':focus-visible') &&
        getComputedStyle(el).outlineStyle === 'solid' && getComputedStyle(el).boxShadow === 'none'));
      await destinations(dialog.locator('details').first(), audio, prefix);
      await checkWidths(page, dialog, [locale, theme, 'dialog'].join(' '));
      await dialog.locator('.catalog-collapse').click();
      assert.equal(await dialog.locator('details[open]').count(), 0);
      await page.keyboard.press('Escape');
      await trigger.and(page.locator(':focus')).waitFor();
    }
  }
  page.off('request', watchTree);
  assert.equal(homeReads, 0, 'Home already has the localized tree');
  // A separate document without a home tree must still show loading and allow retry.
  await page.setViewportSize({width: 800, height: 900});
  await page.goto('/faq');
  const headerTrigger = page.locator('.header-catalog');
  await page.locator('header').getByRole('button', {name: en.Auth.signin, exact: true}).waitFor();
  const release = Promise.withResolvers<void>();
  await page.route('**/api/catalog/tree?*', async route => {
    await release.promise;
    await route.fulfill({status: 503});
  }, {times: 1});
  const loading = dialog.locator('.store-skeleton');
  try {
    await headerTrigger.click();
    await loading.waitFor();
    assert.equal(await loading.getAttribute('aria-hidden'), 'true');
    assert.equal(await dialog.getByRole('status').textContent(), en.CatalogDialog.loading);
    assert.ok(await loading.locator('.bg-skeleton').first().evaluate(el =>
      getComputedStyle(el).animationName === (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'none' : 'store-pulse')));
  } finally {
    release.resolve();
  }
  await dialog.getByRole('alert').waitFor();
  assert.equal(await loading.count(), 0);
  await dialog.getByRole('button', {name: en.CatalogDialog.retry}).click();
  await rows.first().waitFor();
  await dialog.getByRole('button', {name: en.CatalogDialog.dismiss, exact: true}).click();
  let reads = 0;
  await page.route('**/api/catalog/tree?*', route => {
    reads++;
    return route.fulfill({json: []});
  });
  await headerTrigger.click();
  await rows.first().waitFor();
  assert.equal(reads, 0);
  await page.keyboard.press('Escape');
  await page.reload();
  await page.locator('header').getByRole('button', {name: en.Auth.signin, exact: true}).waitFor();
  await headerTrigger.click();
  await dialog.getByText(en.CatalogDialog.empty).waitFor();
  assert.equal(reads, 1);
  await dialog.getByRole('link', {name: en.CatalogDialog.viewAll}).click();
  await page.waitForURL('**/catalog');
}

export async function checkCatalogTouch(page: Page, _email: string, artifacts: string) {
  await page.setViewportSize({width: 320, height: 640});
  await page.goto('/');
  await page.locator('header').getByRole('button', {name: en.Auth.signin, exact: true}).waitFor();
  await page.getByRole('button', {name: en.Directory.departments, exact: true}).tap();
  await page.locator('.department-trigger').first().tap();
  const deep = page.locator('.department-panel .catalog-descendants a').first();
  const href = await deep.getAttribute('href');
  assert.ok(href?.startsWith('/c/electronics/audio/personal-audio/'));
  await page.locator('.department-trigger').first().evaluate(row => row.scrollIntoView({block: 'center'}));
  await page.screenshot({path: join(artifacts, 'home-catalog-mobile.png'), animations: 'disabled'});
  await deep.tap();
  await page.waitForURL('**' + href);
  const categoryGap = await page.locator('.catalog-path').evaluate(nav =>
    document.querySelector('main h1')!.getBoundingClientRect().top - nav.getBoundingClientRect().bottom);
  assert.equal(Math.round(categoryGap), 64);
  await page.goto('/uk');
  await page.locator('header').getByRole('button', {name: uk.Auth.signin, exact: true}).waitFor();
  await page.locator('.department-catalog').tap();
  const dialog = page.locator('.catalog-modal');
  await dialog.locator('summary').first().tap();
  await checkOpenBranch(dialog.locator('summary').first());
  await capture(dialog, join(artifacts, 'catalog-modal-mobile.png'));
  const product = dialog.locator('details[open] .catalog-examples a').first();
  const slug = await product.getAttribute('href');
  assert.ok(slug?.startsWith('/uk/p/'));
  await product.tap();
  await page.waitForURL('**' + slug);
  await dialog.waitFor({state: 'hidden'});
}
