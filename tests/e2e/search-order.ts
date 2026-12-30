import assert from 'node:assert/strict';
import type {Page} from 'playwright-core';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';

declare global {
  interface Window {
    searchProbe: {
      requests: string[]; completions: string[]; aborted: string[];
      lastInput: number; delays: number[]; release?: () => void;
    };
  }
}

// Keep the real endpoint, JSON and UI. A buffered reply can still arrive after its signal
// was aborted. Force this ordering independently of network speed, in this document only.
export async function checkSearchOrder(page: Page, locale: 'en' | 'uk') {
  const prefix = locale === 'uk' ? '/uk' : '';
  const copy = locale === 'en' ? en : uk;
  await page.goto(prefix + '/catalog');
  await page.locator('header').getByRole('button', {name: copy.Auth.signin, exact: true}).waitFor();
  await page.evaluate(() => {
    const probe: Window['searchProbe'] = {requests: [], completions: [], aborted: [], lastInput: 0, delays: []};
    window.searchProbe = probe;
    document.querySelector('.store-search input')!.addEventListener('input', () => {probe.lastInput = performance.now();});
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.pathname !== '/api/catalog/search') return original(input, init);
      const term = url.searchParams.get('q')!;
      probe.requests.push(term);
      probe.delays.push(performance.now() - probe.lastInput);
      init?.signal?.addEventListener('abort', () => probe.aborted.push(term), {once: true});
      const response = await original(input, init);
      const body = await response.arrayBuffer();
      if (term === 'Arco') await new Promise<void>(resolve => {probe.release = resolve;});
      probe.completions.push(term);
      return new Response(body, {status: response.status, headers: response.headers});
    };
  });
  const input = page.locator('header [name=q]:visible');
  const current = page.locator('.suggestions-products a[href="' + prefix + '/p/slope-vertical"]');
  const previous = page.locator('.suggestions-products a[href="' + prefix + '/p/arco-studio"]');
  await input.pressSequentially('Arco', {delay: 20});
  await page.waitForFunction(() => !!window.searchProbe.release);
  await input.fill('Slope');
  await current.waitFor();
  assert.deepEqual(await page.evaluate(() => window.searchProbe.completions), ['Slope']);
  await page.evaluate(() => window.searchProbe.release!());
  await page.waitForFunction(() => window.searchProbe.completions.length === 2);
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const sample = await page.evaluate(() => {
    const {requests, completions, aborted, delays} = window.searchProbe;
    return {requests, completions, aborted, delays};
  });
  assert.deepEqual(sample.requests, ['Arco', 'Slope']);
  assert.deepEqual(sample.completions, ['Slope', 'Arco']);
  assert.deepEqual(sample.aborted, ['Arco']);
  // Permit timer rounding. Rapid intermediate values must never reach the network.
  assert.ok(sample.delays.every(ms => ms >= 295));
  assert.ok(await current.isVisible());
  assert.equal(await previous.count(), 0);

  // Clear an actual in-flight request. Wait for Chromium to confirm cancellation.
  const match = /\/api\/catalog\/search\?.*q=Switchline$/;
  let resume!: () => void;
  const hold = new Promise<void>(done => {resume = done;});
  await page.route(match, async route => {
    await hold;
    await route.continue();
  });
  try {
    const started = page.waitForRequest(match);
    await input.fill('Switchline');
    const request = await started;
    const failed = page.waitForEvent('requestfailed', other => other === request);
    await page.getByRole('button', {name: copy.Search.clearInput, exact: true}).click();
    await page.waitForFunction(() => window.searchProbe.aborted.includes('Switchline'));
    resume();
    await failed;
    assert.equal(await input.inputValue(), '');
    assert.equal(await page.locator('.suggestion-row').count(), 0);
  } finally {
    resume();
    await page.unroute(match);
  }
  await input.fill('Slope');
  await current.waitFor();
  assert.equal(await page.evaluate(() => window.searchProbe.requests.filter(q => q === 'Slope').length), 1);
  await input.press('ArrowDown');
  assert.equal(await current.getAttribute('aria-selected'), 'true');
  await input.press('Enter');
  await page.waitForURL(url => url.pathname === prefix + '/p/slope-vertical' && !url.search);
  await page.locator('.detail-purchase:enabled').first().waitFor();
  return sample.delays.map(Math.round);
}
