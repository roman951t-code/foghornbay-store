/* global document, window */
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';

const browser = await chromium.launch({channel: process.env.PERF_BROWSER_CHANNEL || 'msedge'});
const runs = [];
try {
  for (let trial = 1; trial <= 3; trial++) {
    const context = await browser.newContext({viewport: {width: 390, height: 844}, deviceScaleFactor: 2,
      isMobile: true, hasTouch: true, colorScheme: 'light', reducedMotion: 'no-preference'});
    try {
      const page = await context.newPage();
      await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', {rate: 4});
      await page.goto('http://localhost:3145/');
      const promo = page.locator('.home-promotions');
      const card = page.locator('.product-rail [data-product]').filter({has: page.locator('a[href*="/p/perf-"]')}).first();
      await card.locator('.card-wish:enabled').waitFor();
      await page.evaluate(() => document.fonts.ready);
      await promo.getByRole('button', {name: /pause/i}).click();
      await page.waitForTimeout(400);
      await page.evaluate(() => {
        const delays = [];
        let cls = 0, sum = 0, start = 0, last = 0;
        const observer = new PerformanceObserver(list => {
          for (const entry of list.getEntries()) {
            if (entry.hadRecentInput) continue;
            if (entry.startTime - last >= 1000 || entry.startTime - start >= 5000) {
              sum = 0;
              start = entry.startTime;
            }
            sum += entry.value;
            cls = Math.max(cls, sum);
            last = entry.startTime;
          }
        });
        observer.observe({type: 'layout-shift'});
        for (const type of ['pointerdown', 'pointerup', 'keydown']) {
          document.addEventListener(type, event => {
            if (event.isTrusted) delays.push(Number(Math.max(0, performance.now() - event.timeStamp).toFixed(1)));
          }, true);
        }
        window.readInteraction = () => ({dispatchDelayMs: delays, cls});
      });
      await card.locator('.card-wish').tap();
      await card.locator('.card-wish[aria-pressed=true]').waitFor();
      await card.locator('.card-cart-action').tap();
      const dialog = page.getByRole('dialog');
      await dialog.locator('input[type=radio]:enabled').first().check();
      await dialog.locator('fieldset + button').tap();
      await dialog.waitFor({state: 'detached'});
      await card.locator('.card-cart-action[aria-pressed=true]').waitFor();
      await page.locator('header .header-cart').tap();
      await dialog.locator('[data-cart-line]').first().waitFor();
      await page.keyboard.press('Escape');
      await dialog.waitFor({state: 'detached'});
      await promo.locator('.home-promo-controls button').last().tap();
      await page.waitForFunction(() => document.querySelector('.home-promo-controls .sr-only')?.textContent ===
        '2 / ' + document.querySelectorAll('.home-promo').length);
      await page.waitForTimeout(700);
      const result = await page.evaluate(() => window.readInteraction());
      assert.ok(result.dispatchDelayMs.length >= 10);
      runs.push({trial, ...result});
    } finally {
      await context.close();
    }
  }
  console.log(JSON.stringify({browser: browser.version(), runs}, null, 2));
} finally {
  await browser.close();
}
