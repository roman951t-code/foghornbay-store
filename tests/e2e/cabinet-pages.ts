import assert from 'node:assert/strict';
import {checkCancel} from './storefront-controls';
import {checkRepeatedWishes} from './toasts';
import {checkTypography} from './typography';
import {join} from 'node:path';
import type {Client} from 'pg';
import type {Locator, Page} from 'playwright-core';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';

const widths = [320, 390, 479, 480, 535, 536, 551, 552, 639, 640, 805, 806, 1023, 1024, 1059, 1060, 1313, 1314, 1411, 1412, 1535, 1536, 1560];
const viewed = ['pulse-arc', 'mint-instant', 'ember-driver', 'canvas-eight', 'coral-cam', 'tempo-square'];

async function compare(page: Page, panel: Locator, screen: string, artifacts: string, english: boolean) {
  for (const theme of ['light', 'dark']) {
    await page.evaluate(mode => {
      localStorage.setItem('theme', mode);
      window.dispatchEvent(new StorageEvent('storage', {key: 'theme', newValue: mode}));
    }, theme);
    await page.locator('html.' + theme).waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const width of widths) {
      await page.setViewportSize({width, height: 1100});
      if (width === 320 || width === 1560) await checkTypography(page);
      // Only rendered labels must fit. Hidden hover captions are not button text.
      const fits = await panel.evaluate(root => document.documentElement.scrollWidth <= innerWidth &&
        [...root.querySelectorAll<HTMLElement>('button, a, select')].filter(el => el.getClientRects().length).every(el =>
          el.getBoundingClientRect().left >= -1 && el.getBoundingClientRect().right <= innerWidth + 1 &&
          (!el.matches('button, .store-button') || !el.innerText.trim() || el.scrollWidth <= el.clientWidth + 1)));
      assert.ok(fits, [screen, english ? 'en' : 'uk', theme, width].join(' '));
      if (screen === 'viewed') {
        assert.equal(await panel.locator('.filter-collections').count(), 0);
        assert.equal(await panel.locator('.viewed-clear').evaluate(el => getComputedStyle(el).borderColor),
          theme === 'dark' ? 'rgb(250, 204, 21)' : 'rgb(96, 119, 149)');
        const columns = await panel.locator('.cabinet-products').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
        assert.equal(columns, 1 + [552, 806, 1060, 1314, 1536].filter(min => width >= min).length);
        if (columns > 1) assert.ok(await panel.locator('.product-card').evaluateAll(cards => cards.every(card => {
          const {width} = card.getBoundingClientRect();
          return width >= 240 && width <= 300;
        })), 'Viewed card widths at ' + width);
        const prices = await panel.locator('.card-price').evaluateAll(items => items.map(el => el.getBoundingClientRect().top));
        assert.ok(prices.slice(0, columns).every(top => Math.abs(top - prices[0]) < 1), 'Aligned price row at ' + width);
      }
      if (!english && (width === 390 || width === 1560)) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await panel.screenshot({path: join(artifacts, 'store-' + screen + '-' + theme + '-' + width + '.png'), animations: 'disabled'});
      }
    }
  }
}

async function seedViews(sql: Client, email: string, slugs: string[]) {
  const result = await sql.query(`INSERT INTO "RecentlyViewedProduct" ("userId", "productId", "viewedAt")
    SELECT u.id, p.id, now() - array_position($2::text[], p.slug) * interval '1 minute'
    FROM "User" u CROSS JOIN "Product" p WHERE u.email=$1 AND p.slug=ANY($2::text[])
    ON CONFLICT ("userId", "productId") DO UPDATE SET "viewedAt"=excluded."viewedAt"`, [email, slugs]);
  assert.equal(result.rowCount, slugs.length);
}

export async function checkAccountPages(page: Page, email: string, artifacts: string, sql: Client,
  signIn: (page: Page, email: string) => Promise<void>) {
  await page.goto('/cabinet/reviewed');
  await page.getByText(en.Viewed.signIn, {exact: true}).waitFor();
  await signIn(page, email);
  await seedViews(sql, email, viewed);
  const other = await sql.query(`INSERT INTO "Session" (id, "userId", token, "expiresAt", "userAgent")
    SELECT gen_random_uuid()::text, id, gen_random_uuid()::text, now() + interval '1 day', 'Android Firefox/125'
    FROM "User" WHERE email=$1 RETURNING id`, [email]);
  assert.equal(other.rowCount, 1);
  for (const [prefix, copy] of [['', en], ['/uk', uk]] as const) {
    await page.goto(prefix || '/');
    await page.locator('#home-viewed a').click();
    await page.waitForURL(prefix + '/cabinet/reviewed');
    const history = page.locator('.viewed-history');
    await history.locator('.cabinet-products').waitFor();
    await history.locator('.profile-nav [aria-current="page"]').waitFor();
    assert.deepEqual(await history.locator('[data-product]').evaluateAll(cards => cards.map(c => c.getAttribute('data-product'))), viewed);
    assert.equal(await history.getByRole('combobox').inputValue(), '16');
    await compare(page, history, 'viewed', artifacts, prefix === '');
    if (prefix) await checkRepeatedWishes(page, history, artifacts);
    await history.locator('.viewed-clear').press('Enter');
    const cancel = page.getByRole('alertdialog').getByRole('button', {name: copy.Viewed.cancel}).last();
    await checkCancel(cancel);
    await cancel.click();
    assert.equal(await history.locator('[data-product]').count(), 6);
    await history.getByRole('link', {name: copy.Sessions.title, exact: true}).click();
    const sessions = page.locator('.cabinet-sessions');
    await sessions.locator('.session-list li').first().getByText(copy.Sessions.current, {exact: true}).waitFor();
    assert.equal(await sessions.locator('time').count(), 4);
    await compare(page, sessions, 'sessions', artifacts, prefix === '');
    await page.setViewportSize({width: 320, height: 850});
    await sessions.locator('.session-end').first().press('Enter');
    await sessions.getByText(copy.Sessions.confirmCurrent, {exact: true}).waitFor();
    await checkCancel(sessions.getByRole('button', {name: copy.Sessions.cancel}));
    await sessions.getByRole('button', {name: copy.Sessions.cancel}).press('Escape');
    await sessions.locator('.session-confirm').waitFor({state: 'hidden'});
  }
  await page.locator('.session-end').last().click();
  await page.locator('.session-confirm').getByRole('button', {name: uk.Sessions.end, exact: true}).click();
  await page.locator('.session-list li:nth-child(2)').waitFor({state: 'detached'});
  await page.locator('.session-current').waitFor();
  assert.equal((await sql.query('SELECT id FROM "Session" WHERE id=$1', [other.rows[0].id])).rowCount, 0);

  const all = [...viewed, 'vector-mini', 'axis-pad', 'deskbeam', 'forge-tower'];
  await seedViews(sql, email, all);
  await page.goto('/cabinet/reviewed');
  // Streaming can briefly retain the hidden previous page after the URL changes.
  const history = page.locator('.viewed-history:visible');
  await history.getByRole('combobox').selectOption('8');
  await page.waitForURL(url => url.searchParams.get('perPage') === '8' && !url.searchParams.has('page'));
  await history.locator('.cabinet-pages [aria-current=page] > [aria-hidden=true]').filter({hasText: /^1$/}).waitFor();
  assert.deepEqual(await history.locator('.page-numbers > a, .page-numbers [aria-hidden=true]').allInnerTexts(), ['1', '2']);
  assert.deepEqual(await history.locator('[data-product]').evaluateAll(cards => cards.map(c => c.getAttribute('data-product'))), all.slice(0, 8));
  await history.getByRole('link', {name: en.Listing.next, exact: true}).click();
  await page.waitForURL(url => url.searchParams.get('page') === '2' && url.searchParams.get('perPage') === '8');
  await history.locator('.cabinet-pages [aria-current=page] > [aria-hidden=true]').filter({hasText: /^2$/}).waitFor();
  assert.deepEqual(await history.locator('[data-product]').evaluateAll(cards => cards.map(c => c.getAttribute('data-product'))), all.slice(8));
  await history.locator('.viewed-clear').click();
  await page.getByRole('alertdialog').getByRole('button', {name: en.Viewed.clear}).click();
  await history.getByText(en.Viewed.empty).waitFor();
  await page.reload();
  await history.getByText(en.Viewed.empty).waitFor();
  await checkRecovery(page, artifacts, sql);
}

async function checkRecovery(page: Page, artifacts: string, sql: Client) {
  const panel = page.locator('.recovery-panel');
  const {rows} = await sql.query('SELECT current_database() AS db');
  assert.match(rows[0].db, /^store_e2e_[0-9a-f]{32}$/);
  for (const [prefix, copy] of [['', en], ['/uk', uk]] as const) {
    for (const missing of ['/no-such-page', '/no/such/page', '/p/no-such-product']) {
      const response = await page.goto(prefix + missing);
      assert.equal(response?.status(), 404);
      await panel.getByRole('heading', {name: copy.NotFound.title}).waitFor();
      assert.equal(await page.title(), copy.NotFound.title + ' | FOGHORNBAY', prefix + missing);
    }
    assert.equal(await panel.getByRole('link', {name: copy.Store.catalog}).getAttribute('href'), prefix + '/catalog');
    assert.equal(await panel.getByRole('link', {name: copy.NotFound.home}).getAttribute('href'), prefix || '/');
    await compare(page, panel, 'missing', artifacts, prefix === '');

    // Exercise real error boundaries only in the runner's disposable database.
    for (const [table, path, title, ready] of [
      ['RecentlyViewedProduct', '/cabinet/reviewed', copy.PageError.title, '.viewed-history'],
      ['VariantMarkdown', '/catalog', copy.Directory.unavailable, '.filter-directory']
    ] as const) {
      await sql.query('ALTER TABLE "' + table + '" RENAME TO "e2e_unavailable"');
      try {
        await page.goto(prefix + path);
        await panel.getByRole('heading', {name: title}).waitFor();
        assert.ok(!(await panel.innerText()).includes(table));
        if (path === '/catalog') await compare(page, panel, 'error', artifacts, prefix === '');
      } finally {
        await sql.query('ALTER TABLE "e2e_unavailable" RENAME TO "' + table + '"');
      }
      await panel.getByRole('button', {name: copy.Directory.retry}).click();
      await page.locator(ready).first().waitFor({state: 'attached'});
      await panel.waitFor({state: 'hidden'});
    }
  }
}
