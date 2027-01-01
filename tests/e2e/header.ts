import assert from 'node:assert/strict';
import {join} from 'node:path';
import type {Locator, Page} from 'playwright-core';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import {categories as ukCategories, products as ukProducts} from '../../prisma/fixtures/demo/catalog.uk.json';
import {checkSearchOrder} from './search-order';

const widths = [320, 359, 360, 390, 429, 430, 431, 535, 536, 537, 767, 768, 769, 791,
  959, 960, 961, 994, 1023, 1024, 1025, 1199, 1200, 1201, 1265, 1511, 1512, 1513, 1535, 1536, 1537, 1920];

async function checkSearchFocus(input: Locator, theme: string) {
  const indicators = await input.evaluate(field => {
    const frame = getComputedStyle(field.parentElement!);
    const style = getComputedStyle(field);
    return [field.matches(':focus'), frame.backgroundColor, frame.borderTopColor,
      frame.outlineColor, frame.outlineStyle, frame.outlineWidth, frame.outlineOffset,
      frame.boxShadow, style.outlineStyle, style.boxShadow, style.borderTopWidth];
  });
  assert.deepEqual(indicators, [true, theme === 'light' ? 'rgb(244, 244, 245)' : 'rgb(24, 24, 27)',
    'rgba(0, 0, 0, 0)', theme === 'light' ? 'rgb(29, 69, 111)' : 'rgb(234, 179, 8)',
    'solid', '2px', '-2px', 'none', 'none', 'none', '0px']);
}

export async function checkHeaderHover(page: Page) {
  const header = page.locator('header.store-chrome');
  const menu = header.locator('.header-brand button');
  await menu.hover();
  assert.equal(await menu.evaluate(el => getComputedStyle(el, '::before').border), '1px solid rgb(250, 250, 250)');
  for (const [selector, color] of [
    ['.header-account', 'rgb(251, 146, 60)'], ['.header-wish', 'rgb(248, 113, 113)'],
    ['.header-cart', 'rgb(22, 163, 74)'], ['.header-theme', 'rgb(251, 146, 60)']
  ]) {
    const icon = header.locator(selector);
    await icon.hover();
    assert.equal(await icon.evaluate(el => getComputedStyle(el, '::before').backgroundColor), color, selector);
  }
  await header.locator('.search-submit').hover();
  assert.equal(await header.locator('.search-submit').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(234, 179, 8)');
  await page.mouse.move(0, 0);
}

export async function checkHeader(page: Page, artifacts: string, locale: string, theme: string, authenticated: boolean) {
  const header = page.locator('header.store-chrome');
  const strip = page.locator('.service-strip');
  const backgrounds = await page.locator('body, header.store-chrome, footer.store-chrome')
    .evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundImage));
  assert.deepEqual(backgrounds, ['none', 'none', 'none']);
  const copy = locale === 'uk' ? uk.ServiceStrip : en.ServiceStrip;
  assert.deepEqual(await strip.locator('.service-label, p .sr-only, a').allTextContents(), [copy.demo, copy.offer, copy.contact]);
  assert.ok(await strip.locator('button').isHidden());
  const contact = strip.getByRole('link', {name: copy.contact, exact: true});
  assert.equal(await contact.getAttribute('href'), 'https://example.test/');
  assert.equal(await contact.getAttribute('target'), '_blank');
  assert.equal(await contact.getAttribute('rel'), 'noopener noreferrer');
  await page.evaluate(() => document.fonts.ready);
  for (const width of widths) {
    await page.setViewportSize({width, height: 900});
    const label = [locale, theme, authenticated ? 'account' : 'guest', width].join(' ');
    const layout = await header.evaluate(el => {
      const actions = el.querySelector('.header-actions')!.getBoundingClientRect();
      const search = el.querySelector('.store-search')!.getBoundingClientRect();
      const strip = document.querySelector('.service-strip')!;
      const box = strip.getBoundingClientRect();
      const gap = innerWidth < 768 ? 16 : 24;
      const main = document.querySelector('main')!;
      const footer = document.querySelector('footer.store-chrome')!;
      const contacts = footer.querySelector('.footer-contacts')!;
      const icons = contacts.getBoundingClientRect();
      const copyright = footer.querySelector('.footer-base span')!.getBoundingClientRect();
      const elements = [...el.querySelectorAll('button, a')].filter(node => node.getClientRects().length);
      const bounds = elements.map(element => element.getBoundingClientRect());
      return {
        footer: footer.getBoundingClientRect().top - main.getBoundingClientRect().bottom === 4 * gap &&
          parseFloat(getComputedStyle(main).paddingBottom) === 0 && footer.scrollWidth <= footer.clientWidth &&
          Boolean(footer.querySelector('.footer-compact')!.getClientRects().length) === (innerWidth < 1024) &&
          Boolean(footer.querySelector('h2')!.getClientRects().length) === (innerWidth >= 1024) &&
          (innerWidth < 768 || innerWidth >= 1024 || footer.clientHeight <= 250) &&
          Math.abs(icons.left + icons.width / 2 - document.documentElement.clientWidth / 2) < 1 &&
          (innerWidth < 768 ? icons.bottom <= copyright.top : icons.left >= copyright.right) &&
          [...contacts.children].every(node => node.clientWidth >= 44 && node.clientHeight >= 44),
        strip: box.top - el.getBoundingClientRect().bottom === gap && main.getBoundingClientRect().top - box.bottom === 2 * gap &&
          parseFloat(getComputedStyle(main).paddingTop) === 0 && strip.scrollWidth <= strip.clientWidth &&
          getComputedStyle(strip).flexDirection === (innerWidth < 536 ? 'column' : 'row') &&
          strip.getAnimations({subtree: true}).length === 0 &&
          [...strip.children].every(node => node.scrollWidth <= node.clientWidth + 1),
        catalog: el.querySelector('.header-catalog')!.getBoundingClientRect().width > 0,
        logo: el.querySelector<HTMLImageElement>('.header-brand img')!.getBoundingClientRect().width,
        wordmark: el.querySelector('.header-brand img:last-child')!.getBoundingClientRect().width,
        twoRows: search.top >= actions.bottom,
        searchWidth: el.querySelector('input')!.getBoundingClientRect().width,
        aligned: ['.store-header', 'main', 'footer .store-content'].every(selector => {
          const node = document.querySelector(selector)!;
          const rect = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          return rect.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) === 1512 &&
            Math.abs(rect.left * 2 + rect.width - document.documentElement.clientWidth) < 1;
        }),
        fits: el.scrollWidth <= el.clientWidth && elements.every((item, i) => {
          const rect = bounds[i];
          return rect.left >= 0 && rect.right <= el.clientWidth && rect.height >= 44 && rect.width >= 44 &&
            item.scrollWidth <= item.clientWidth + 1 && bounds.slice(i + 1).every(b =>
              rect.right <= b.left || b.right <= rect.left || rect.bottom <= b.top || b.bottom <= rect.top);
        })
      };
    });
    assert.equal(layout.catalog, width >= 536 && width < 960, label);
    assert.ok(layout.strip, 'Demo and services strip ' + label);
    assert.ok(layout.footer, 'Footer contacts ' + label);
    assert.equal(layout.twoRows, width < 960, label);
    assert.equal(layout.logo > 0, width >= 430 && width < 768, label);
    assert.equal(layout.wordmark, width >= 768 ? 210 : 0, label);
    assert.ok(layout.fits && layout.searchWidth >= 160, label + ' ' + JSON.stringify(layout));
    if (width >= 1536) assert.ok(layout.aligned, label);
    if (!authenticated && [320, 768, 994, 1023].includes(width)) {
      const compact = page.locator('.footer-compact');
      const prefix = locale === 'uk' ? '/uk' : '';
      const paths = await compact.locator('a:visible').evaluateAll(links => links.map(link => link.getAttribute('href')));
      assert.deepEqual(paths.sort(), [prefix || '/', prefix + '/catalog', prefix + '/shipping-terms', prefix + '/return-refund'].sort());
      assert.ok(await compact.evaluate(nav => nav.clientHeight <= 144));
      const summary = compact.locator('summary');
      await summary.press('Enter');
      await compact.locator('a[href="' + prefix + '/privacy-policy"]').waitFor();
      assert.ok(await compact.evaluate(nav => nav.scrollWidth <= nav.clientWidth));
      await summary.click();
      await compact.locator('details[open]').waitFor({state: 'hidden'});
      await page.evaluate(() => window.scrollTo(0, 0));
    }
    if (!authenticated && (width === 320 || width === 1265)) {
      const input = header.getByRole('combobox');
      await input.click();
      await checkSearchFocus(input, theme);
      if (locale === 'uk') {
        await input.fill('Arco');
        const product = header.getByRole('option', {name: /Arco Studio/i}).first();
        await product.locator('img').waitFor();
        assert.ok(await header.locator('.suggestion-row .suggestion-category').first().innerText());
        assert.equal(await product.locator('mark').innerText(), 'Arco');
        await checkSearchFocus(input, theme);
        await page.screenshot({path: join(artifacts, 'search-' + width + '-' + theme + '.png'),
          clip: {x: 0, y: 0, width, height: 430}, animations: 'disabled'});
        await input.fill('');
      }
      await input.press('Escape');
      await input.press('Tab');
      await page.keyboard.press('Shift+Tab');
      await checkSearchFocus(input, theme);
      await input.blur();
    }
    if (!authenticated && locale === 'uk' && [320, 791, 1265].includes(width)) {
      if (width === 320) {
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        const arrow = page.locator('.back-to-top');
        await arrow.waitFor();
        const bounds = (await arrow.boundingBox())!;
        const mail = (await page.locator('.footer-contacts a[href^="mailto:"]').boundingBox())!;
        assert.ok(bounds.y + bounds.height <= mail.y, 'Back to top must clear the email target');
      }
      await page.locator('.footer-base').screenshot({path: join(artifacts, 'footer-' + width + '-' + theme + '.png'), animations: 'disabled'});
      await page.evaluate(() => window.scrollTo(0, 0));
      await header.screenshot({path: join(artifacts, 'header-' + width + '-' + theme + '.png'), animations: 'disabled'});
      if (width === 1265) {
        const trigger = header.locator('.language-trigger');
        await trigger.focus();
        await trigger.press('Tab');
        await page.keyboard.press('Shift+Tab');
        assert.ok(await trigger.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle === 'solid' &&
          getComputedStyle(el.querySelector('.language-value')!).boxShadow === 'none'));
        await trigger.click();
        await header.locator('a[hreflang=en]').hover();
        await page.screenshot({path: join(artifacts, 'language-' + theme + '.png'), clip: {x: 0, y: 0, width, height: 178}});
        await page.keyboard.press('Escape');
      }
    }
  }
}

async function checkSearchDestinations(page: Page) {
  const search = page.locator('.store-search');
  const input = search.getByRole('combobox');
  const keyboards = [ukCategories.electronics, ukCategories.computing, ukCategories.input, ukCategories.keyboards];
  for (const [locale, term, path] of [
    ['uk', ukCategories.keyboards.name.slice(0, 4).toLowerCase(), '/uk/c/' + keyboards.map(category => category.slug).join('/')],
    ['en', 'keyboard', '/c/electronics/computing/input-devices/keyboards']
  ]) {
    const prefix = locale === 'uk' ? '/uk' : '';
    await page.setViewportSize({width: locale === 'en' ? 390 : 1536, height: 844});
    await page.goto(prefix || '/');
    const camera = locale === 'uk' ? ukProducts['mint-instant'].name.split(' ')[0].toLowerCase() : 'camera';
    await input.fill(camera);
    const matches = search.locator('.suggestion-match');
    await matches.first().waitFor();
    const hint = (prefix ? uk : en).Search.descriptionMatch;
    assert.equal(await matches.first().textContent(), hint);
    if (prefix) assert.equal(await search.locator('a[href="/uk/p/steadypod"]').getAttribute('aria-description'), hint);
    assert.ok(await search.locator('.suggestions-products mark').count() > 0);
    assert.ok(await search.locator('.suggestions-products .suggestion-label').evaluateAll(labels =>
      labels.every(label => label.querySelectorAll('mark, .suggestion-match').length === 1)));
    await input.fill(term);
    const row = search.locator('.suggestion-row').filter({hasText: 'Switchline 65'});
    const category = row.locator('.suggestion-category');
    await category.waitFor();
    const categoryLinks = search.locator('.suggestion-category');
    const destinations = await categoryLinks.evaluateAll(links => links.map(link => link.getAttribute('href')));
    const shortcuts = search.locator('.suggestions-categories a');
    assert.deepEqual(await shortcuts.evaluateAll(links => links.map(link => link.getAttribute('href'))), [...new Set(destinations)]);
    assert.ok(destinations.length > new Set(destinations).size);
    assert.equal(await search.locator('.suggestions-categories mark, .suggestion-category mark').count(), 0);
    assert.equal(decodeURIComponent((await category.getAttribute('href'))!), path);
    assert.equal(await row.locator('a').first().getAttribute('href'), prefix + '/p/switchline-65');
    if (locale === 'uk') {
      assert.ok(await shortcuts.count() > 1);
      await category.click();
    } else {
      await category.tap();
    }
    await page.locator('.product-grid [data-product="switchline-65"]').waitFor();
    assert.equal(decodeURIComponent(new URL(page.url()).pathname), path);
    assert.equal(new URL(page.url()).search, '');
    if (locale === 'uk') {
      await page.goto('/uk/catalog');
      await input.fill(term);
      await category.waitFor();
      await input.press('ArrowDown');
      assert.equal(await row.locator('a').first().getAttribute('aria-selected'), 'true');
      await input.press('ArrowDown');
      assert.equal(await category.getAttribute('aria-selected'), 'true');
      assert.equal(await search.locator('[aria-selected=true]').count(), 1);
      await input.press('Enter');
      await page.waitForURL(url => decodeURIComponent(url.pathname) === path);
      await page.locator('.product-grid [data-product="switchline-65"]').waitFor();
    }
  }
}

export async function checkHeaderActions(page: Page, artifacts: string) {
  const header = page.locator('header.store-chrome');
  const picker = header.locator('.language-trigger');
  const search = header.getByRole('combobox');
  await page.setViewportSize({width: 791, height: 800});
  await page.goto('/catalog');
  await header.getByRole('button', {name: en.Auth.signin, exact: true}).waitFor();
  const catalog = header.getByRole('button', {name: en.Store.catalog, exact: true});
  await catalog.tap();
  await page.getByRole('dialog').getByRole('link', {name: en.CatalogDialog.viewAll}).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({state: 'hidden'});
  // Radix restores focus on the next task after unmounting the dialog.
  await catalog.and(page.locator(':focus')).waitFor();

  const toggle = header.getByRole('button', {name: en.Search.suggestions});
  await toggle.tap();
  assert.equal(await search.getAttribute('aria-expanded'), 'true');
  await search.fill('Arco');
  await header.getByRole('option', {name: /Arco Studio/i}).first().waitFor();
  await page.setViewportSize({width: 960, height: 800});
  assert.equal(await search.inputValue(), 'Arco');
  await search.press('ArrowDown');
  assert.ok(await search.getAttribute('aria-activedescendant'));
  await search.press('Escape');
  assert.equal(await search.getAttribute('aria-expanded'), 'false');
  await toggle.click();
  await header.getByRole('button', {name: en.Search.clearInput}).click();
  assert.equal(await search.inputValue(), '');

  await page.setViewportSize({width: 320, height: 640});
  await picker.tap();
  await header.locator('input').tap();
  assert.equal(await picker.getAttribute('aria-expanded'), 'false');
  await picker.press('ArrowDown');
  const alternate = header.locator('a[hreflang=uk]');
  await alternate.waitFor();
  await page.waitForFunction(() => document.activeElement?.matches('header a[hreflang=uk]'));
  await page.keyboard.press('Escape');
  assert.ok(await picker.evaluate(node => node === document.activeElement));
  await page.goto('/c/electronics/audio/personal-audio/headphones?feature=a&feature=b#main');
  await header.getByRole('button', {name: en.Auth.signin, exact: true}).waitFor();
  const before = page.url();
  const trail = page.locator('.catalog-path');
  const opener = trail.locator('.path-catalog');
  assert.equal(await trail.locator('[aria-current=page]').count(), 1);
  await opener.tap();
  await page.locator('.catalog-modal summary').first().waitFor();
  await page.keyboard.press('Escape');
  await opener.and(page.locator(':focus')).waitFor();
  assert.equal(page.url(), before);
  await picker.tap();
  const href = await alternate.getAttribute('href');
  assert.ok(href && href.startsWith('/uk/c/') && href.endsWith('?feature=a&feature=b#main'));
  assert.ok(!href.includes('/electronics/audio/personal-audio/headphones'));
  await alternate.tap();
  await page.waitForURL(new URL(href, page.url()).href);
  assert.equal(await page.locator('html').getAttribute('lang'), 'uk');

  await checkSearchDestinations(page);
  await checkSearchOrder(page, 'en');
  await checkSearchOrder(page, 'uk');
  await page.setViewportSize({width: 1920, height: 900});
  await page.goto('/uk');
  await page.evaluate(() => document.fonts.ready);
  const services = page.locator('.service-strip');
  const bounds = await services.boundingBox();
  assert.equal(bounds?.width, 1512);
  assert.equal(bounds?.x, 204);
  await page.screenshot({path: join(artifacts, 'home-wide.png'), animations: 'disabled'});
  await checkServiceMotion(page);
}

async function checkServiceMotion(page: Page) {
  const strip = page.locator('.service-strip');
  const button = strip.locator('button');
  await page.setViewportSize({width: 320, height: 740});
  await page.emulateMedia({reducedMotion: 'no-preference'});
  try {
    await strip.scrollIntoViewIfNeeded();
    await button.waitFor();
    const link = strip.locator('a');
    const initial = await link.boundingBox();
    await strip.locator('.service-caret').waitFor({state: 'attached'});
    await button.tap();
    const paused = strip.locator('button[aria-label="' + uk.ServiceStrip.resume + '"]');
    await paused.waitFor();
    await page.waitForFunction(() => {
      const animations = document.querySelector('.service-strip')!.getAnimations({subtree: true});
      return animations.length === 2 && animations.every(a => a.playState === 'paused' && !a.pending);
    });
    const state = () => strip.evaluate(el => [
      el.querySelector('[data-typed]')!.getAttribute('data-typed'),
      ...el.getAnimations({subtree: true}).map(a => a.currentTime)
    ]);
    const snapshot = await state();
    await page.waitForTimeout(350);
    assert.deepEqual(await state(), snapshot);
    assert.deepEqual(await link.boundingBox(), initial);
    await paused.press('Space');
    await page.waitForFunction(previous => {
      const strip = document.querySelector('.service-strip')!;
      return strip.querySelector('[data-typed]')!.getAttribute('data-typed') !== previous &&
        strip.getAnimations({subtree: true}).every(a => a.playState === 'running');
    }, snapshot[0]);
    for (const phrase of [uk.ServiceStrip.invitation, uk.ServiceStrip.question, uk.ServiceStrip.offer]) {
      await page.waitForFunction(expected => {
        const active = document.querySelector('.service-strip [data-typed]');
        return active?.textContent === expected && active.getAttribute('data-typed') === String(expected.length);
      }, phrase);
      assert.deepEqual(await link.boundingBox(), initial);
      assert.equal(await strip.locator('p .sr-only').textContent(), uk.ServiceStrip.offer);
    }
    await checkPlaybackPreferences(page);
  } finally {await page.emulateMedia({reducedMotion: 'reduce'});}
  await button.waitFor({state: 'hidden'});
  await strip.locator('[data-typed]').waitFor({state: 'detached'});
  assert.equal(await strip.locator('p [aria-hidden]').textContent(), uk.ServiceStrip.offer);
  assert.equal(await strip.evaluate(el => el.getAnimations({subtree: true}).length), 0);
}

async function checkPlaybackPreferences(page: Page) {
  const control = (tab: Page, name: string) => tab.getByRole('button', {name, exact: true});
  await control(page, uk.ServiceStrip.pause).click();
  await page.reload();
  await control(page, uk.ServiceStrip.resume).waitFor();
  await control(page, uk.Home.pause).click();
  const other = await page.context().newPage();
  try {
    await other.setViewportSize({width: 390, height: 844});
    await other.emulateMedia({reducedMotion: 'no-preference'});
    await other.goto('/');
    await control(other, en.Home.play).waitFor();
    await control(other, en.ServiceStrip.resume).press('Space');
    await control(page, uk.ServiceStrip.pause).waitFor();
    await control(page, uk.Home.play).waitFor();
    await control(other, en.Home.play).click();
    await control(page, uk.Home.pause).waitFor();
    await other.reload();
    await control(other, en.Home.pause).waitFor();
    await control(other, en.ServiceStrip.pause).waitFor();
  } finally { await other.close(); }
}
