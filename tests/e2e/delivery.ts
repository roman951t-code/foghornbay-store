import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {Browser, BrowserContext, Locator, Page} from 'playwright-core';
import type {Client} from 'pg';
import {categories} from '../../prisma/fixtures/demo/catalog.uk.json';
import {categories as english} from '../../prisma/fixtures/demo/catalog.en.json';
import {addSelectedSku, signIn} from './journeys';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import {cartDelivery, installDeliveryProbe, pageDelivery} from './delivery-observer';
import {checkSearchOrder} from './search-order';
import {checkBudget, deliveryLimits, deliveryTrials} from './delivery-budget';

const routes = ['home', 'category', 'listing', 'product', 'checkout'] as const;
const payloadRoutes = [...routes, 'faq'] as const;
type Route = typeof payloadRoutes[number];
type Locale = 'uk' | 'en';
type Cookies = Awaited<ReturnType<BrowserContext['cookies']>>;
const profiles = {
  phone: {width: 390, height: 844, dpr: 2, cpu: 4, mbps: 10, latency: 50},
  desktop: {width: 1440, height: 900, dpr: 1, cpu: 1, mbps: 0, latency: 0}
};
type Device = keyof typeof profiles;
const sku = 'FB-ARS-SLV';
const product = '/p/arco-studio?sku=' + sku;

function routePath(route: Route, locale: Locale) {
  const tree = locale === 'uk' ? categories : english;
  const path = [tree.electronics, tree.audio, tree.listening, tree.headphones].map(node => encodeURIComponent(node.slug));
  const paths = {home: '', faq: '/faq', product, category: '/c/' + path[0], listing: '/c/' + path.join('/'), checkout: '/checkout'};
  return ((locale === 'uk' ? '/uk' : '') + paths[route]) || '/';
}

async function buyerCookies(browser: Browser, origin: string, email: string) {
  const ctx = await browser.newContext({baseURL: origin, hasTouch: true});
  try {
    const page = await ctx.newPage();
    await page.goto('/');
    await signIn(page, email);
    await page.goto(product);
    await addSelectedSku(page);
    await page.goto('/checkout');
    await page.locator('.checkout-lines').filter({hasText: sku}).waitFor();
    return await ctx.cookies();
  } finally {await ctx.close();}
}

async function load(page: Page, route: Route, locale: Locale, phone: boolean, theme: string) {
  const response = await page.goto(routePath(route, locale), {waitUntil: 'load'});
  assert.equal(response?.status(), 200);
  const ready = {faq: 'main article summary', home: '.product-rail [data-product]', category: '.product-grid [data-product]', listing: '.product-grid [data-product]',
    product: '.detail-purchase:enabled', checkout: '.checkout-lines'};
  await page.locator(ready[route]).first().waitFor({state: 'attached'});
  if (route === 'checkout') assert.ok((await page.locator('.checkout-lines').innerText()).includes(sku));
  if (route === 'product') assert.equal(await page.locator('[name=product-sku]:checked').first().inputValue(), sku);
  await page.waitForFunction(() => window.deliveryProbe?.lcp && window.deliveryProbe.sessionEffect);
  await page.evaluate(async () => {await document.fonts.ready;});
  await page.waitForTimeout(500);
  assert.equal(await page.locator('html').getAttribute('lang'), locale);
  assert.ok(await page.locator('html').evaluate((el, name) => el.classList.contains(name), theme));
  const sample = await page.evaluate(pageDelivery);
  assert.ok(sample.bytes.document > 0 && sample.decodedDocument > 0);
  assert.equal(sample.duplicateScripts, 0, 'Repeated script transfer on ' + route);
  const encoding = response!.headers()['content-encoding'] ?? 'identity';
  if (route !== 'checkout' && route !== 'faq') assert.ok(sample.image, 'Missing main image paint on ' + route);
  const cart = page.locator('header .header-cart');
  if (phone) await cart.tap();
  else await cart.press('Enter');
  await page.locator('.cart-modal ' + (route === 'checkout' ? '[data-cart-line]' : '[data-cart-empty]')).first().waitFor();
  await page.waitForFunction(() => window.deliveryProbe.content && window.deliveryProbe.inputs.some(e => e.entryType === 'first-input'));
  await page.waitForTimeout(200);
  const timings = await page.evaluate(cartDelivery);
  const after = await page.evaluate(pageDelivery);
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({state: 'hidden'});
  return {...sample, ...timings, encoding, dialogJs: after.bytes.js - sample.bytes.js};
}

async function pair(browser: Browser, origin: string, device: Device, locale: Locale, route: Route, trial: number, cookies: Cookies) {
  const {width, height, dpr, cpu, mbps, latency} = profiles[device];
  const phone = device === 'phone';
  const theme = trial % 2 ? 'light' : 'dark';
  const ctx = await browser.newContext({baseURL: origin, viewport: {width, height}, deviceScaleFactor: dpr,
    locale, timezoneId: 'Europe/Kyiv', colorScheme: theme, isMobile: phone, hasTouch: phone, serviceWorkers: 'block'});
  try {
    if (route === 'checkout') await ctx.addCookies(cookies);
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', () => errors.push('pageerror'));
    page.on('console', message => {if (message.type() === 'error') errors.push('console');});
    page.on('response', response => {if (response.status() >= 400) errors.push(String(response.status()));});
    await page.addInitScript(installDeliveryProbe);
    if (phone) {
      const session = await ctx.newCDPSession(page);
      await session.send('Emulation.setCPUThrottlingRate', {rate: cpu});
      await session.send('Network.enable');
      await session.send('Network.emulateNetworkConditions', {offline: false, latency,
        downloadThroughput: mbps * 125000, uploadThroughput: mbps * 125000});
    }
    const results = [];
    for (const cache of ['cold', 'warm']) {
      const sample = await load(page, route, locale, phone, theme);
      if (cache === 'cold') assert.ok(sample.bytes.js > 0 && sample.bytes.font > 0);
      else assert.ok(sample.cached > 0, 'Expected browser cache reuse');
      assert.deepEqual(errors, []);
      results.push({device, locale, route, trial, theme, cache, ...sample});
      await page.goto('about:blank');
    }
    return results;
  } finally {await ctx.close();}
}

async function purchase(browser: Browser, origin: string, cookies: Cookies, touch: boolean) {
  const prefix = touch ? '/uk' : '';
  const copy = touch ? uk : en;
  const {width, height, dpr} = touch ? profiles.phone : profiles.desktop;
  const ctx = await browser.newContext({baseURL: origin, viewport: {width, height}, hasTouch: touch,
    deviceScaleFactor: dpr, isMobile: touch, colorScheme: touch ? 'dark' : 'light'});
  try {
    const page = await ctx.newPage();
    const delays = await checkSearchOrder(page, touch ? 'uk' : 'en');
    console.log('Delivery search', touch ? 'uk' : 'en', delays);
    const activate = async (target: Locator, key = 'Enter') => {
      if (touch) await target.tap();
      else await target.press(key);
    };
    await ctx.addCookies(cookies);
    await page.goto(prefix + product);
    const add = page.locator('.detail-purchase:visible').first();
    // The first order uses the original cart. The second buyer session must add it again.
    if (!touch) {
      await page.locator('.detail-purchase[aria-pressed=false]:enabled').first().waitFor({state: 'attached'});
      await activate(add);
    }
    await page.locator('.detail-purchase[aria-pressed=true]:visible').first().waitFor();
    await activate(page.locator('header .header-cart'));
    const modal = page.locator('.cart-modal');
    await modal.locator('[data-cart-line]').filter({hasText: sku}).waitFor();
    await activate(modal.getByRole('link', {name: copy.Cart.checkout, exact: true}));
    const submit = page.locator('.checkout-summary > button[type=submit]');
    await page.locator('.checkout-lines').filter({hasText: sku}).waitFor();
    assert.ok(await submit.isDisabled());
    for (const [name, value] of Object.entries({given: 'Demo', family: 'Shopper', phone: '+14155550155',
      city: 'Kyiv', addressLine1: '24 Demo Street', postalCode: '01001'})) {
      await page.locator('main [name=' + name + ']').fill(value);
    }
    await page.locator('[name=countryCode]').selectOption('UA');
    assert.ok(await submit.isDisabled());
    await activate(page.locator('main [name=saveDetails]'));
    await page.locator('[name=terms]:enabled').waitFor();
    assert.ok(await submit.isDisabled());
    await activate(page.locator('[name=terms]'), 'Space');
    assert.ok(await submit.isDisabled());
    await activate(page.locator('[name=privacy]'), 'Space');
    assert.ok(await submit.isEnabled());
    const total = await page.locator('[data-checkout-total]').innerText();
    await activate(submit);
    await page.locator('[data-order-id]').waitFor();
    assert.equal(await page.locator('.receipt .checkout-total dd').innerText(), total);
    return delays;
  } finally {await ctx.close();}
}

export async function runDelivery(browser: Browser, origin: string, nonce: string, artifacts: string, sql: Client, payload = false) {
  const selected = payload ? payloadRoutes : routes;
  const email = nonce + '@example.test';
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM "Product"')).rows[0].n, 84);
  const cookies = await buyerCookies(browser, origin, email);
  const samples = [];
  for (let trial = 1; trial <= deliveryTrials; trial++) {
    for (const device of ['phone', 'desktop'] as const) for (const locale of ['uk', 'en'] as const) {
      for (const route of selected) {
        console.log(payload ? 'Payload sampling' : 'Delivery sampling', trial, device, locale, route);
        const group = await pair(browser, origin, device, locale, route, trial, cookies);
        samples.push(...group);
      }
    }
  }
  const touch = await purchase(browser, origin, cookies, true);
  const keyboard = await purchase(browser, origin, cookies, false);
  const effects = await sql.query('SELECT count(*)::int AS orders FROM "Order"');
  assert.equal(effects.rows[0].orders, 2);
  const groups = Object.groupBy(samples, row => [row.device, row.locale, row.route, row.cache].join('-'));
  const exceeded: string[] = [];
  for (const [label, group] of Object.entries(groups)) {
    for (const key of checkBudget(group!).exceeded) exceeded.push(label + '/' + key);
  }
  assert.equal(Object.keys(groups).length, selected.length * 2 * 2 * 2);
  await writeFile(join(artifacts, 'delivery.json'), JSON.stringify({browser: browser.version(), profiles, samples,
    limits: deliveryLimits, exceeded, searchDelayMs: {touch, keyboard}, orders: 2}) + '\n');
  console.log(payload ? 'Payload saved' : 'Delivery saved', samples.length, artifacts);
  assert.deepEqual(exceeded, [], 'Delivery budget exceeded: ' + exceeded.join(', '));
}
