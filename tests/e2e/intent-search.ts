import assert from 'node:assert/strict';
import type {Browser, Page} from 'playwright-core';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';

declare global {
  interface Window {
    finishOldSearch?: () => void;
    oldSearchAborted?: boolean;
  }
}

// Deliberately deliver a superseded response even when its abort signal was received.
async function reverseResponses(page: Page) {
  await page.evaluate(() => {
    const real = window.fetch;
    window.fetch = (url, options) => {
      if (url !== '/api/catalog/search' || options?.method !== 'POST') return real(url, options);
      window.fetch = real;
      options.signal?.addEventListener('abort', () => {window.oldSearchAborted = true;});
      return new Promise<Response>(resolve => {
        window.finishOldSearch = () => resolve(Response.json({products: [], fallback: false}));
      });
    };
  });
}

export async function checkIntentSearch(browser: Browser, origin: string) {
  for (const locale of ['en', 'uk'] as const) {
    const {IntentSearch: copy, Search: classic} = locale === 'en' ? en : uk;
    const prefix = locale === 'en' ? '' : '/uk';
    const page = await browser.newPage({baseURL: origin, reducedMotion: 'reduce', hasTouch: true});
    page.setDefaultTimeout(20000);
    const requests: string[] = [];
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().startsWith(origin + '/api/catalog/search')) requests.push(request.url());
    });
    await page.goto(prefix + '/faq', {timeout: 90000});
    const trigger = page.getByRole('button', {name: copy.title, exact: true});
    const caption = trigger.locator('.card-action-caption');
    const field = page.getByRole('combobox', {name: classic.label});
    const dialog = page.getByRole('dialog', {name: copy.title});
    const text = dialog.getByRole('textbox');
    const submit = dialog.getByRole('button', {name: copy.submit, exact: true});
    await trigger.waitFor();
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => document.fonts.ready);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(mode => {
        localStorage.setItem('theme', mode);
        window.dispatchEvent(new StorageEvent('storage', {key: 'theme', newValue: mode}));
      }, theme);
      await page.locator('html.' + theme).waitFor();
      assert.equal(await trigger.getAttribute('title'), null);
      await page.keyboard.press('Tab');
      await trigger.focus();
      await caption.waitFor();
      assert.equal(await caption.innerText(), copy.title);
      await trigger.press('Escape');
      await caption.waitFor({state: 'hidden'});
      await field.click();
      await field.fill('Rill');
      await page.locator('.suggestion[href$="/p/rill-podcast"]').waitFor();
      await field.press('Escape');
      for (const width of [320, 367, 368, 369, 429, 430, 479, 480, 481, 511, 512, 513, 535, 536, 537, 767, 768,
        959, 960, 961, 1060, 1061, 1199, 1200, 1440]) {
        await page.setViewportSize({width, height: 812});
        const size = await trigger.boundingBox();
        assert.ok(size && size.width >= 44 && size.height >= 44 && size.x + size.width <= width);
        assert.ok((await field.boundingBox())!.width >= 116, 'Search field too narrow at ' + width);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (width > 536 && ![960, 1440].includes(width)) continue;
        if (width === 320 || width === 1440) {
          await page.locator('#store-header').screenshot({path: '.local/intent-header-' + locale + '-' + theme + '-' + width + '.png'});
        }
        if (width === 320) await trigger.tap();
        else await trigger.press('Enter');
        await text.waitFor();
        assert.ok(await text.evaluate(node => {
          const css = getComputedStyle(node);
          const frame = getComputedStyle(node.parentElement!);
          return node.matches(':focus') && css.outlineStyle === 'none' && css.boxShadow === 'none' &&
            css.borderTopWidth === '0px' && frame.outlineWidth === '2px' && frame.outlineOffset === '-2px' &&
            frame.outlineColor === (document.documentElement.classList.contains('dark')
              ? 'rgb(234, 179, 8)' : 'rgb(29, 69, 111)');
        }), 'One visible search border at ' + width);
        assert.ok(await caption.isHidden());
        assert.ok(await dialog.evaluate(node => node.scrollWidth === node.clientWidth &&
          Array.from(node.querySelectorAll('button')).every(button => button.clientWidth >= button.scrollWidth &&
            getComputedStyle(button).whiteSpace === 'nowrap' && button.offsetHeight >= 44 && button.offsetHeight <= 48)));
        const counter = dialog.locator('.intent-counter');
        assert.equal(await dialog.evaluate(el => el.clientWidth), Math.min(width - 16, 720));
        assert.equal(await counter.evaluate(el => parseFloat(getComputedStyle(el).fontSize)),
          await text.evaluate(el => parseFloat(getComputedStyle(el).fontSize)) - 1);
        assert.equal(await counter.innerText(), '0 / 100');
        await text.fill('x'.repeat(101));
        assert.equal((await text.inputValue()).length, 100);
        assert.equal(await counter.innerText(), '100 / 100');
        await dialog.getByRole('button', {name: classic.clearInput}).click();
        assert.equal(await text.inputValue(), '');
        assert.ok(await text.evaluate(node => node.matches(':focus')));
        await dialog.getByRole('button', {name: copy.record}).click();
        assert.equal(await text.inputValue(), copy.record);
        assert.equal(await counter.innerText(), copy.record.length + ' / 100');
        if (width === 320 || width === 1440) {
          await page.screenshot({path: '.local/intent-' + locale + '-' + theme + '-' + width + '.png', animations: 'disabled'});
        }
        await text.press('Escape');
        await dialog.waitFor({state: 'hidden'});
        await page.waitForFunction(() => document.activeElement?.classList.contains('intent-trigger'));
        assert.equal(await field.inputValue(), 'Rill');
      }
    }
    assert.equal(requests.length, 0);
    await trigger.click();
    await dialog.getByRole('button', {name: copy.record}).click();
    await submit.click();
    const matches = dialog.locator('.intent-result');
    await matches.first().waitFor();
    assert.equal(await matches.first().getAttribute('href'), prefix + '/p/rill-podcast');
    assert.deepEqual(requests, [origin + '/api/catalog/search']);
    await dialog.getByRole('button', {name: copy.light}).click();
    await text.press('Enter');
    await dialog.locator('a[href$="/p/nocturne-lamp"]').waitFor();
    await dialog.getByRole('button', {name: copy.listen}).click();
    await submit.click();
    await dialog.locator('a[href$="/p/pebble-buds"]').waitFor();
    await page.screenshot({path: '.local/intent-' + locale + '-results.png', animations: 'disabled'});
    await text.fill('Nocturne');
    await submit.click();
    await dialog.getByText(copy.fallback).waitFor();
    await dialog.locator('a[href$="/p/nocturne-lamp"]').waitFor();
    await text.fill('zzzz404');
    await submit.click();
    await dialog.getByText(copy.empty, {exact: false}).waitFor();
    await page.route('**/api/catalog/search', route => route.fulfill({status: 503}), {times: 1});
    await submit.click();
    await dialog.getByText(copy.error).waitFor();
    await reverseResponses(page);
    await text.fill('old query');
    await submit.click();
    await dialog.getByText(classic.loading).waitFor();
    await text.fill('FB-RIL-SLV');
    await submit.click();
    await dialog.locator('a[href$="/p/rill-podcast"]').waitFor();
    assert.ok(await page.evaluate(() => {window.finishOldSearch?.(); return window.oldSearchAborted;}));
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    assert.equal(await matches.first().getAttribute('href'), prefix + '/p/rill-podcast');
    assert.equal(page.url(), origin + prefix + '/faq');
    assert.equal(await page.evaluate(lang => localStorage.getItem('foghorn.search.v1.' + lang), locale), null);
    await text.press('Escape');
    await field.press('Enter');
    await page.waitForURL(origin + prefix + '/catalog?q=Rill');
    assert.equal(await page.evaluate(lang => localStorage.getItem('foghorn.search.v1.' + lang), locale), '["Rill"]');
    assert.equal(requests.length, 7);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('PASSED local intent search in both locales, both themes and 25 header widths.');
}
