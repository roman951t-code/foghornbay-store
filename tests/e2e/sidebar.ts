import assert from 'node:assert/strict';
import {checkCancel} from './storefront-controls';
import {join} from 'node:path';
import type {Client} from 'pg';
import type {Page} from 'playwright-core';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import {checkHeader} from './header';
import {contactEmail} from '../../src/lib/store-contact';

async function checkAccountDialog(page: Page, copy: typeof en, prefix: string) {
  const trigger = page.locator('header').getByRole('button', {name: copy.Auth.account, exact: true});
  await trigger.press('Enter');
  const dialog = page.getByRole('dialog', {name: copy.Auth.account});
  await dialog.getByRole('button', {name: copy.Auth.signout, exact: true}).waitFor();
  const links = dialog.getByRole('link');
  assert.deepEqual(await links.allTextContents(),
    [copy.Profile.title, copy.Orders.title, copy.Reviews.title, copy.Viewed.title, copy.Sessions.title]);
  assert.deepEqual(await links.evaluateAll(items => items.map(item => item.getAttribute('href'))),
    ['', '/orders', '/feedback', '/reviewed', '/sessions'].map(path => prefix + '/cabinet' + path));
  for (const width of [320, 375, 376, 1440]) {
    await page.setViewportSize({width, height: width < 400 ? 568 : 900});
    const actions = dialog.locator('.auth-content .store-button');
    assert.equal(await actions.count(), 6);
    assert.ok(await actions.evaluateAll(items => items.every(item => {
      const style = getComputedStyle(item);
      const icon = item.querySelector('svg[aria-hidden=true]');
      return icon?.getBoundingClientRect().width === 18 && style.whiteSpace === 'nowrap' &&
        item.scrollWidth <= item.clientWidth + 1 && Math.abs(item.getBoundingClientRect().width - item.parentElement!.clientWidth) < 1 &&
        style.borderTopWidth === '1px' && style.borderTopColor === style.color && style.backgroundColor === 'rgba(0, 0, 0, 0)';
    })), 'Signed-in actions at ' + width);
  }
  const icons = await dialog.locator('.auth-content .store-button svg').evaluateAll(nodes => nodes.map(node => node.innerHTML));
  await page.keyboard.press('Escape');
  await trigger.and(page.locator(':focus')).waitFor();
  return icons;
}

export async function checkSidebar(page: Page, artifacts: string, authenticated: boolean) {
  const actor = authenticated ? 'account' : 'guest';
  for (const [locale, copy] of [['uk', uk], ['en', en]] as const) {
    await page.goto(locale === 'uk' ? '/uk/catalog' : '/catalog');
    const trigger = page.getByRole('button', {name: copy.Store.menu, exact: true});
    await page.getByRole('button', {name: authenticated ? copy.Auth.account : copy.Auth.signin, exact: true}).waitFor();
    for (const theme of ['light', 'dark']) {
      if ((await page.locator('html').getAttribute('class'))?.split(' ').includes('dark') !== (theme === 'dark')) {
        await page.getByRole('button', {name: theme === 'dark' ? copy.Home.switchToDark : copy.Home.switchToLight}).click();
      }
      await checkHeader(page, artifacts, locale, theme, authenticated);
      const icons = authenticated ? await checkAccountDialog(page, copy, locale === 'uk' ? '/uk' : '') : null;
      await trigger.focus();
      await page.keyboard.press('Enter');
      const drawer = page.getByRole('dialog', {name: copy.Store.menu});
      const remove = drawer.getByRole('button', {name: copy.Sidebar.deleteAccount, exact: true});
      if (icons) {
        const destinations = drawer.locator('.sidebar-account-links a:not([href$="/wishlist"]) svg');
        const sidebarIcons = await destinations.evaluateAll(nodes => nodes.map(node => node.innerHTML));
        const signOut = drawer.getByRole('button', {name: copy.Auth.signout, exact: true});
        sidebarIcons.push(await signOut.locator('svg').evaluate(node => node.innerHTML));
        assert.deepEqual(icons, sidebarIcons);
      }
      assert.equal(await drawer.locator('.sidebar-group').count(), authenticated ? 3 : 2);
      assert.equal(await remove.count(), authenticated ? 1 : 0);
      assert.equal(await drawer.locator('.sidebar-contacts a').count(), 5);
      assert.equal(await drawer.locator('.sidebar-contacts a[href^="mailto:"]').getAttribute('href'), 'mailto:' + contactEmail);
      const destinations = (selector: string) => page.locator(selector + ' a').evaluateAll(links =>
        links.map(link => [link.getAttribute('aria-label'), link.getAttribute('href')]));
      assert.deepEqual(await destinations('.footer-contacts'), await destinations('.sidebar-contacts'));
      await drawer.locator('summary').first().click();
      assert.equal(await drawer.locator('details').first().getAttribute('open'), null);
      await drawer.locator('summary').first().click();
      for (const [width, height] of [[320, 640], [639, 800], [640, 800], [768, 1024], [1440, 1292]]) {
        await page.setViewportSize({width, height});
        const geometry = await drawer.evaluate(el => {
          const bounds = el.getBoundingClientRect();
          return {width: bounds.width, top: bounds.top, bottom: bounds.bottom,
            overflow: [...el.querySelectorAll('button, a, .sidebar-body')].some(control => control.scrollWidth > control.clientWidth + 1),
            footer: el.querySelector('.sidebar-contacts')!.getBoundingClientRect().bottom};
        });
        assert.ok(Math.abs(geometry.width - 320) < 2 && Math.abs(geometry.top) < 2 && Math.abs(geometry.bottom - height) < 2);
        assert.ok(!geometry.overflow && Math.abs(geometry.footer - height) < 2, locale + ' ' + theme + ' ' + width);
      }
      await page.evaluate(() => document.fonts.ready);
      await drawer.screenshot({path: join(artifacts, 'sidebar-' + actor + '-' + locale + '-' + theme + '.png'), animations: 'disabled'});
      if (authenticated) {
        await remove.click();
        const confirm = page.getByRole('alertdialog', {name: copy.Sidebar.confirmTitle});
        await confirm.waitFor();
        const warning = confirm.getByText(copy.Sidebar.confirmBody, {exact: true});
        await warning.waitFor();
        assert.equal(await confirm.getAttribute('aria-describedby'), await warning.getAttribute('id'));
        assert.equal(await confirm.locator('button:focus').innerText(), copy.Sidebar.cancel);
        await checkCancel(confirm.locator('button:focus'));
        await confirm.screenshot({path: join(artifacts, 'delete-' + locale + '-' + theme + '.png'), animations: 'disabled'});
        await page.setViewportSize({width: 320, height: 568});
        assert.ok(await confirm.evaluate(el => el.scrollWidth <= el.clientWidth && [...el.querySelectorAll('button')].every(b => b.scrollWidth <= b.clientWidth + 1)));
        await page.keyboard.press('Escape');
        await confirm.waitFor({state: 'hidden'});
        await remove.and(page.locator(':focus')).waitFor();
      }
      await page.keyboard.press('Escape');
      await drawer.waitFor({state: 'hidden'});
      await trigger.and(page.locator(':focus')).waitFor();
    }
  }
  // The remaining checkout and receipt snapshots use the shared light browser profile.
  await page.getByRole('button', {name: en.Home.switchToLight}).click();
  await page.setViewportSize({width: 1440, height: 900});
  if (authenticated) {
    await page.getByRole('button', {name: en.Store.menu, exact: true}).click();
    await page.getByRole('dialog').getByRole('link', {name: en.Sessions.title, exact: true}).click();
    await page.waitForURL('**/cabinet/sessions');
    await page.locator('.store-sidebar').waitFor({state: 'hidden'});
  }
}

export async function deleteAfterPurchase(page: Page, sql: Client, receipt: string) {
  const other = await page.context().newPage();
  try {
    const before = await sql.query('SELECT o."customerId", o."quoteId", c."userId" FROM "Order" o JOIN "Customer" c ON c.id = o."customerId" WHERE o.id = $1', [receipt]);
    assert.equal(before.rowCount, 1);
    const {customerId, quoteId, userId} = before.rows[0];
    const purchased = await sql.query('SELECT "variantId" FROM "CheckoutItem" WHERE "orderId"=$1', [receipt]);
    const stock = async () => (await sql.query('SELECT id, stock FROM "ProductVariant" WHERE id = ANY($1::uuid[]) ORDER BY id',
      [purchased.rows.map(row => row.variantId)])).rows;
    const remaining = await stock();
    assert.ok(remaining.length > 0);
    assert.equal((await sql.query('SELECT 1 FROM "NewsletterPreference" WHERE "userId"=$1 AND subscribed', [userId])).rowCount, 0);
    await other.goto('/cabinet/orders');
    await other.getByRole('button', {name: en.Auth.account, exact: true}).waitFor();
    const longName = 'Shopper'.repeat(10);
    await sql.query('UPDATE "User" SET name = $1 WHERE id = $2', [longName, userId]);
    await page.setViewportSize({width: 320, height: 568});
    await page.reload();
    await page.getByRole('button', {name: en.Store.menu, exact: true}).tap();
    const retryKey = 'foghorn-reorder-v1:' + encodeURIComponent(userId) + ':' + receipt;
    const theme = await page.evaluate(() => localStorage.getItem('theme'));
    for (const tab of [page, other]) {
      await tab.evaluate(({owner, retryKey}) => {
        sessionStorage.setItem('foghorn-checkout-v1', JSON.stringify({owner, pending: null, fields: {
          given: 'Demo', family: 'Shopper', middle: '', email: '', phone: '', countryCode: 'UA', city: 'Demo',
          addressLine1: 'Sample', addressLine2: '', region: '', postalCode: '', terms: false, privacy: false
        }}));
        sessionStorage.setItem(retryKey, JSON.stringify({key: crypto.randomUUID(), locale: 'en'}));
      }, {owner: userId, retryKey});
    }
    const drawer = page.getByRole('dialog', {name: en.Store.menu});
    const profile = drawer.getByRole('link', {name: longName, exact: true});
    assert.ok(await profile.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    const remove = drawer.getByRole('button', {name: en.Sidebar.deleteAccount, exact: true});
    await remove.tap();
    const prompt = page.getByRole('alertdialog');
    await prompt.getByRole('button', {name: en.Sidebar.cancel, exact: true}).last().tap();
    await prompt.waitFor({state: 'hidden'});
    await remove.tap();
    const confirm = prompt.getByRole('button', {name: en.Sidebar.deleteAccount, exact: true});
    await page.route('**/api/auth/delete-store-account', route => route.fulfill({status: 503, json: {}}), {times: 1});
    await confirm.tap();
    await prompt.getByRole('alert').waitFor();
    for (const tab of [page, other]) {
      assert.ok(await tab.evaluate(key => !!sessionStorage.getItem(key) && !!sessionStorage.getItem('foghorn-checkout-v1'), retryKey));
    }
    assert.equal((await sql.query('SELECT 1 FROM "Order" WHERE id = $1', [receipt])).rowCount, 1);
    const confirmed = page.waitForResponse(r => r.url().endsWith('/api/auth/delete-store-account'));
    await confirm.tap();
    assert.equal((await confirmed).status(), 200);
    await other.locator('header').getByRole('button', {name: en.Auth.signin, exact: true}).waitFor();
    await page.locator('header').getByRole('button', {name: en.Auth.signin, exact: true}).waitFor();
    for (const tab of [page, other]) {
      await tab.waitForFunction(key => !sessionStorage.getItem(key) && !sessionStorage.getItem('foghorn-checkout-v1'), retryKey);
      assert.equal(await tab.evaluate(() => localStorage.getItem('theme')), theme);
    }
    assert.deepEqual(await stock(), remaining);
    for (const [table, field, id] of [
      ['User', 'id', userId], ['Account', 'userId', userId], ['Session', 'userId', userId],
      ['Customer', 'id', customerId], ['Cart', 'customerId', customerId], ['CheckoutQuote', 'id', quoteId],
      ['Order', 'id', receipt], ['CheckoutItem', 'orderId', receipt], ['OrderNotification', 'orderId', receipt],
      ['OrderEvent', 'orderId', receipt], ['OrderPayment', 'orderId', receipt]
    ]) {
      const result = await sql.query('SELECT 1 FROM "' + table + '" WHERE "' + field + '"=$1', [id]);
      assert.equal(result.rowCount, 0, 'Account deletion must erase ' + table);
    }
  } finally {await other.close();}
}
