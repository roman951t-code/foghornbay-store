/* global window, document */
import {chromium} from 'playwright-core';

const base = 'http://localhost:3145';
const samples = 5;
const runs = [];
const browser = await chromium.launch({channel: process.env.PERF_BROWSER_CHANNEL || 'msedge'});
try {
  for (const mobile of [false, true]) {
    const locale = mobile ? 'uk' : 'en';
    const prefix = mobile ? '/uk' : '';
    const electronics = mobile ? (await import('../prisma/fixtures/demo/catalog.uk.json', {with: {type: 'json'}})).default.categories.electronics.slug : 'electronics';
    for (const [name, path, ready] of [
      ['home', '/', '.product-rail [data-product]'],
      ['catalog', '/catalog', '[data-product]'],
      ['department', '/c/' + encodeURIComponent(electronics), 'main nav img'],
      ['product', '/p/perf-arco-studio-p01', '.detail-purchase:enabled']
    ]) {
      for (let trial = 0; trial <= samples; trial++) {
        const ctx = await browser.newContext({viewport: mobile ? {width: 390, height: 844} : {width: 1440, height: 900},
          deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile, colorScheme: 'light', locale,
          reducedMotion: 'no-preference'});
        try {
          const page = await ctx.newPage();
          if (mobile) await (await ctx.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', {rate: 4});
          await page.addInitScript(() => {
            window.perfLcp = null;
            new PerformanceObserver(list => {
              for (const entry of list.getEntries()) window.perfLcp = entry.startTime;
            }).observe({type: 'largest-contentful-paint', buffered: true});
          });
          const response = await page.goto(base + (prefix && path === '/' ? prefix : prefix + path), {waitUntil: 'load', timeout: 60000});
          if (response?.status() !== 200) throw new Error('Could not load ' + name);
          await page.locator(ready).first().waitFor();
          if (name === 'catalog' && !await page.locator('[data-product] a[href*="/p/perf-"]').count()) {
            throw new Error('Expected performance product links in the catalog.');
          }
          await page.evaluate(() => document.fonts.ready);
          await page.waitForFunction(() => window.perfLcp !== null);
          // A fixed observation window also includes paints just after hydration.
          await page.waitForTimeout(500);
          const metrics = await page.evaluate(() => {
            const nav = performance.getEntriesByType('navigation')[0];
            return {ttfbMs: Math.round(nav.responseStart - nav.startTime),
              fcpMs: Math.round(performance.getEntriesByName('first-contentful-paint')[0].startTime),
              observedLcpMs: Math.round(window.perfLcp), documentBytes: nav.decodedBodySize};
          });
          if (trial) runs.push({locale, name, trial, ...metrics});
        } finally {
          await ctx.close();
        }
      }
    }
  }
  console.log(JSON.stringify({browser: browser.version(), origin: base, samples, runs}, null, 2));
} finally {
  await browser.close();
}
