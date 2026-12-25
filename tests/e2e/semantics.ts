import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {Browser, Page} from 'playwright-core';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import {categories} from '../../prisma/fixtures/demo/catalog.uk.json';
import {checkRelationships, inspect, type Scan} from './accessible-journey';
import {browserProfile} from './journeys';

async function checkRails(page: Page) {
  const rails = page.locator('.product-rail:visible');
  assert.ok(await rails.count() > 0);
  for (const rail of await rails.all()) {
    const title = await rail.locator('h2').innerText();
    assert.equal(await page.getByRole('region', {name: title, exact: true}).count(), 1, 'Expected one rail landmark');
    assert.equal(await rail.getByRole('region').count(), 0);
  }
  const viewport = page.locator('.rail > .carousel-viewport[tabindex="0"]').first();
  if (await viewport.count()) {
    const position = viewport.locator('..').locator('.rail-heading [aria-live]');
    await viewport.press('ArrowRight');
    await position.filter({hasText: /^2\D/}).waitFor();
    await viewport.press('Home');
    await position.filter({hasText: /^1\D/}).waitFor();
    assert.ok(await viewport.evaluate(node => node === document.activeElement));
  }
}

// Observe both the hidden streaming segment and the active tree, including the interval before hydration.
function watchListing() {
  new MutationObserver(() => {
    const headings = [...document.querySelectorAll('.listing-results h2')];
    if (!headings.length) return;
    const ids = new Set(headings.map(heading => heading.id));
    if (ids.size !== headings.length || headings.some(heading => !heading.id ||
      heading.parentElement?.getAttribute('aria-labelledby') !== heading.id)) {
      Reflect.set(window, 'invalidListingReference', true);
    }
    Reflect.set(window, 'observedListing', true);
  }).observe(document, {childList: true, subtree: true, attributes: true, attributeFilter: ['id', 'aria-labelledby']});
}

async function checkListing(page: Page, copy: typeof en, drawer: boolean) {
  const results = page.locator('main section.listing-results');
  const title = results.locator('h2');
  const id = await title.getAttribute('id');
  assert.ok(id);
  const current = results.locator('.cabinet-pages [aria-current=page]');
  const label = copy.Listing.page.replace('{page}', '1').replace('{pages}', '6');
  assert.ok((await current.ariaSnapshot()).includes(label), 'Missing localized page position');
  const trigger = page.getByRole('button', {name: copy.Listing.filters, exact: true});
  if (drawer) {
    await trigger.press('Enter');
    await page.getByRole('dialog', {name: copy.Listing.filters}).waitFor();
    await checkRelationships(page, 'open filter drawer');
  }
  const radio = page.getByRole('radio', {name: copy.Listing.inStock, exact: true});
  const live = page.locator('main .listing-results h2[aria-live=polite], .filter-drawer .sr-only[aria-live=polite]');
  assert.equal(await live.count(), 1);
  await radio.press('Space');
  await page.waitForURL(url => url.searchParams.get('inStock') === '1');
  await live.filter({hasText: /68/}).waitFor();
  assert.equal(await live.count(), 1);
  assert.ok(await radio.evaluate(node => node === document.activeElement));
  if (drawer) {
    await page.keyboard.press('Escape');
    await trigger.and(page.locator(':focus')).waitFor();
  }
  assert.equal(await title.getAttribute('id'), id);
  assert.equal(await title.getAttribute('aria-live'), 'polite');
  const filters = results.getByRole('navigation', {name: copy.Listing.active});
  const remove = copy.Listing.remove.replace('{filter}', copy.Listing.inStock);
  const active = filters.getByRole('link', {name: remove, exact: true});
  await active.waitFor();
  assert.equal(await active.evaluate(link => getComputedStyle(link).backgroundColor), 'rgba(0, 0, 0, 0)');
  await filters.getByRole('link', {name: copy.Listing.clear, exact: true}).waitFor();
  assert.ok(await filters.evaluate(nav => nav.scrollWidth <= nav.clientWidth &&
    [...nav.querySelectorAll('a')].every(link => link.getBoundingClientRect().height >= 44 && link.scrollWidth <= link.clientWidth)));
  await results.locator('[rel=next]').press('Enter');
  await current.locator('[aria-hidden=true]').filter({hasText: /^2$/}).waitFor();
  await page.goBack();
  await current.locator('[aria-hidden=true]').filter({hasText: /^1$/}).waitFor();
  await checkRelationships(page, 'back to filtered results');
  await page.goBack();
  await title.filter({hasText: /84/}).waitFor();
  assert.ok(await page.evaluate(() => Reflect.get(window, 'observedListing') && !Reflect.get(window, 'invalidListingReference')));
}

async function delayedCatalog(page: Page, path: string) {
  const gate = Promise.withResolvers<void>();
  await page.route('**/*.js*', async route => {
    await gate.promise;
    await route.continue();
  });
  try {
    await page.goto(path, {waitUntil: 'commit'});
    await page.locator('main .listing-results h2').waitFor();
    await checkRelationships(page, 'streamed catalog');
  } finally {
    gate.resolve();
    // Wait for every held request to finish before removing the handler.
    await page.unrouteAll({behavior: 'wait'});
  }
  await page.waitForLoadState();
  await page.locator('header .header-account[aria-busy=false]').waitFor();
  await checkRelationships(page, 'hydrated catalog');
}

export async function runSemantics(browser: Browser, origin: string, artifacts: string) {
  assert.ok(process.env.E2E_AXE_PATH, 'Provide a trusted local axe-core browser bundle');
  const source = await readFile(process.env.E2E_AXE_PATH, 'utf8');
  const scans: Scan[] = [];
  for (const width of [320, 768, 1440]) for (const colorScheme of ['light', 'dark'] as const) {
    for (const [prefix, copy, category] of [['/uk', uk, categories.electronics.slug], ['', en, 'electronics']] as const) {
      const page = await browser.newPage({...browserProfile, baseURL: origin, viewport: {width, height: 860},
        colorScheme, hasTouch: width < 960});
      page.setDefaultTimeout(10_000);
      try {
        const errors: string[] = [];
        page.on('pageerror', () => errors.push('page'));
        page.on('console', msg => {if (msg.type() === 'error') errors.push('console');});
        await page.addInitScript(watchListing);
        for (const path of ['', '/faq', '/c/' + encodeURIComponent(category), '/catalog', '/p/arco-studio',
          '/p/luna-round', '/p/dockline-seven', '/p/axis-pad', '/wishlist', '/cart', '/checkout', '/cabinet']) {
          const route = prefix + path || '/';
          assert.equal((await page.goto(route))?.status(), 200);
          await page.locator('header .header-account[aria-busy=false]').waitFor();
          await page.locator('main h1:visible').waitFor();
          if (path === '/catalog') await page.locator('main .listing-results h2').waitFor();
          const scan = await inspect(page, route, source, scans, true);
          assert.equal(scan.theme, colorScheme);
          assert.equal(scan.language, prefix ? 'uk' : 'en');
          assert.deepEqual(scan.review.filter(rule => rule === 'aria-prohibited-attr' || rule === 'duplicate-id-aria'), []);
          await checkRelationships(page, route);
          if (!path || path.startsWith('/p/')) await checkRails(page);
          if (path === '/catalog') await checkListing(page, copy, width < 960);
          assert.deepEqual(errors, [], route);
        }
        await delayedCatalog(page, prefix + '/catalog');
        assert.deepEqual(errors, []);
        console.log('PASSED semantic routes', prefix || 'uk', width, colorScheme);
      } finally {await page.close();}
    }
  }
  await writeFile(join(artifacts, 'semantics.json'), JSON.stringify({browser: browser.version(), scans}) + '\n');
  console.log('PASSED semantics', scans.length, artifacts);
}
