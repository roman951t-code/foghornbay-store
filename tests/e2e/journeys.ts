import assert from 'node:assert/strict';
import {join} from 'node:path';
import type {Client} from 'pg';
import type {Browser, Locator, Page, Request} from 'playwright-core';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import ukCurrency from '../../src/i18n/currency.uk.json';
import {checkAuthDialogs, compareDialogs, enterLocalCode} from './auth-dialogs';
import {checkCatalogTouch, compareCatalog} from './catalog-navigation';
import {compareCheckout} from './checkout-layout';
import {checkCheckoutRecovery} from './checkout-recovery';
import {checkIndexing} from './indexing';
import {checkToast} from './toasts';
import {checkCancel, checkMiddleName, checkSelection} from './storefront-controls';
import {checkAccountPages} from './cabinet-pages';
import {checkPrivateViews, checkPublicFreshness, checkSeededRendering} from './response-freshness';
import {checkCabinetCollections} from './cabinet-collections';
import {checkProductDetail, checkTouchDetail} from './product-detail';
import {checkProductFilters} from './product-filters';
import {checkProductRails, checkTouchRail} from './product-carousels';
import {checkHeaderActions} from './header';
import {checkSidebar, deleteAfterPurchase} from './sidebar';
import {checkFieldFocus, checkInformationFonts, checkPageFonts, checkTypography} from './typography';
import {checkInitialRendering} from './initial-render';
import type {QuoteView} from '../../src/lib/checkout-view';

export const browserProfile = {
  locale: 'en-US', timezoneId: 'Europe/Kyiv', viewport: {width: 1440, height: 900},
  deviceScaleFactor: 1, colorScheme: 'light', reducedMotion: 'reduce'
} as const;

const wishPrefix = 'foghorn.wishlist.v1.';
const button = (page: Page, name: string) => page.getByRole('button', {name, exact: true}).filter({visible: true}).first();

async function submitAuth(page: Page, control: Locator, endpoint: string) {
  async function submit() {
    const [response] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/auth/' + endpoint, {timeout: 75_000}),
      control.click({timeout: 75_000})
    ]);
    return response.status();
  }
  const status = await submit();
  if (status === 429) {
    // All shoppers use the same loopback address. Let the real auth cooldown finish.
    await page.getByRole('dialog').getByRole('alert').waitFor();
    assert.equal(await submit(), 200);
  } else assert.equal(status, 200);
}

export async function signIn(page: Page, email: string) {
  const dialog = page.getByRole('dialog');
  await button(page, en.Auth.signin).click();
  await dialog.getByRole('button', {name: en.Auth.emailCode, exact: true}).click();
  await dialog.getByRole('textbox', {name: en.Auth.email, exact: true}).fill(email);
  await dialog.locator('[name=consent]').check();
  await submitAuth(page, dialog.getByRole('button', {name: en.Auth.sendCode}), 'email-otp/send-verification-otp');
  await enterLocalCode(dialog, 'sign-in', email);
  await submitAuth(page, dialog.getByRole('button', {name: en.Auth.verifyCode}), 'sign-in/email-otp');
  await dialog.waitFor({state: 'hidden'});
  await button(page, en.Auth.account).waitFor();
}

async function signOut(page: Page) {
  await button(page, en.Store.menu).click();
  await page.getByRole('dialog').getByRole('button', {name: en.Auth.signout}).click();
  await button(page, en.Auth.signin).waitFor();
}

export async function addSelectedSku(page: Page) {
  const buy = page.locator('.detail-purchase:visible').first();
  await buy.click();
  await page.locator('.detail-purchase[aria-pressed=true]:visible').first().waitFor();
}

async function snapshot(page: Page, element: Locator, path: string) {
  await checkPageFonts(page);
  await element.screenshot({path, animations: 'disabled'});
}

async function acknowledge(page: Page, copy: typeof en.Checkout) {
  const place = button(page, copy.place);
  const terms = page.locator('[name=terms]:enabled');
  const privacy = page.locator('[name=privacy]:enabled');
  await terms.waitFor();
  assert.ok(!await terms.isChecked() && !await privacy.isChecked());
  assert.ok(await place.isDisabled());
  await terms.press('Space');
  assert.ok(await terms.isChecked() && await place.isDisabled());
  await privacy.tap();
  assert.ok(await privacy.isChecked() && await place.isEnabled());
}

export async function address(page: Page, email: string, copy: typeof en.Checkout) {
  const place = button(page, copy.place);
  const save = page.locator('main [name=saveDetails]');
  assert.equal(await page.locator('main [name=email]').inputValue(), email);
  assert.ok(await place.isDisabled());
  for (const [name, value] of Object.entries({given: 'Demo', family: 'Shopper', phone: '+14155550155',
    city: 'Kyiv', addressLine1: '24 Demo Street', postalCode: '01001'})) {
    await page.locator('main [name=' + name + ']').fill(value);
  }
  await page.locator('[name=countryCode]').selectOption('UA');
  assert.ok(await place.isDisabled());
  await save.click();
  await acknowledge(page, copy);
}

async function purchase(page: Page, email: string, artifacts: string, sql: Client) {
  await checkInitialRendering(page);
  await checkInformationFonts(page, artifacts);
  await checkHeaderActions(page, artifacts);
  await checkSidebar(page, artifacts, false);
  await page.setViewportSize(browserProfile.viewport);
  await page.goto('/uk/cart');
  await page.locator('main [data-cart-empty]').filter({hasText: uk.Cart.empty}).waitFor();
  await checkTypography(page);
  assert.equal(await page.locator('main .cart-read-state').count(), 0);
  await page.goto('/catalog?q=Arco');
  await page.locator('input[name=inStock][value="1"]:visible').check();
  await page.waitForURL(url => url.searchParams.get('inStock') === '1');
  await page.locator('[data-product="arco-studio"] h3 a:visible').click();
  const sku = 'FB-ARS-SLV';
  await page.locator('label').filter({has: page.locator('input[value="' + sku + '"]')}).click();
  await page.waitForURL(url => url.searchParams.get('sku') === sku);
  await addSelectedSku(page);
  await page.locator('header .header-cart').click();
  const cart = page.getByRole('dialog');
  await cart.locator('[data-cart-line]').filter({hasText: sku}).waitFor();
  for (const viewport of [{width: 497, height: 1232}, {width: 320, height: 568}]) {
    await page.setViewportSize(viewport);
    assert.ok(await cart.evaluate(dialog => {
      const rect = dialog.getBoundingClientRect();
      const field = dialog.querySelector('.cart-promo input')!.getBoundingClientRect();
      const apply = dialog.querySelector('.cart-promo [type=submit]')!.getBoundingClientRect();
      return Math.abs(rect.top - (innerHeight - rect.bottom)) < 1 && rect.top >= 0 &&
        apply.top > field.bottom && Math.abs(field.width - apply.width) < 1 &&
        [...dialog.querySelectorAll('.store-icon, .cart-remove')].every(el => getComputedStyle(el).borderWidth === '0px');
    }), 'Centered cart and stacked promo at ' + viewport.width);
  }
  await page.setViewportSize(browserProfile.viewport);
  assert.deepEqual(await cart.locator('.cart-stepper > *').evaluateAll(controls =>
    controls.map(node => getComputedStyle(node).cursor)), ['default', 'pointer', 'pointer']);
  assert.equal(await cart.locator('.cart-remove').first().evaluate(el => getComputedStyle(el).cursor), 'pointer');
  for (const theme of ['light', 'dark']) {
    await page.evaluate(mode => {
      localStorage.setItem('theme', mode);
      window.dispatchEvent(new StorageEvent('storage', {key: 'theme', newValue: mode}));
    }, theme);
    await page.locator('html.' + theme).waitFor();
    await checkFieldFocus(cart.locator('.cart-promo input'));
    await snapshot(page, cart.locator('.cart-promo'), join(artifacts, 'cart-promo-' + theme + '.png'));
  }
  await cart.getByRole('button', {name: en.Cart.clearCart, exact: true}).click();
  const cancel = cart.getByRole('button', {name: en.Cart.cancel, exact: true});
  await checkCancel(cancel);
  await cancel.click();
  assert.equal(await cart.locator('[data-cart-line]').count(), 1);
  await cart.getByRole('link', {name: en.Cart.checkout, exact: true}).click();
  await page.locator('.checkout-login').waitFor();
  await compareCheckout(page, artifacts, true);
  await signIn(page, email);
  await page.locator('.checkout-lines').getByText(sku, {exact: false}).waitFor();
  await compareCheckout(page, artifacts, false);
  const firstProfile = await page.context().newPage();
  try {
    await firstProfile.goto('/cabinet');
    const delivery = firstProfile.locator('.profile-address-form');
    assert.equal(await delivery.locator('[name=addressLine1]').inputValue(), '');
    await delivery.getByRole('button', {name: en.Profile.add}).waitFor();
    assert.equal(await delivery.getByRole('button', {name: en.Profile.delete}).count(), 0);
    const method = firstProfile.locator('.profile-notification:visible');
    assert.ok(await method.locator('[value=email]').isChecked());
    assert.ok(await method.locator('[value=phone]').isDisabled());
    const contacts = firstProfile.locator('.profile-contact');
    await contacts.locator('[name=phone]').fill('+14155550155');
    const owner = (await sql.query('SELECT id FROM "User" WHERE email=$1', [email])).rows[0].id;
    await contacts.getByRole('button', {name: en.Auth.sendCode, exact: true}).click();
    const dialog = firstProfile.getByRole('dialog');
    await enterLocalCode(dialog, 'phone-verification', '+14155550155', owner);
    await dialog.getByRole('button', {name: en.Profile.confirmContact}).click();
    await method.locator('[value=phone]:enabled').waitFor();
    await firstProfile.reload();
    assert.equal(await contacts.locator('[name=phone]').inputValue(), '+14155550155');
  } finally {await firstProfile.close();}
  await page.reload();
  await page.locator('main [name=phone]:enabled').waitFor();
  assert.equal(await page.locator('main [name=phone]').inputValue(), '+14155550155');
  await address(page, email, en.Checkout);
  await page.locator('main [name=addressLine2]').fill('Unit B');
  assert.ok(await button(page, en.Checkout.place).isDisabled());
  assert.ok(!(await page.locator('[name=terms]').isChecked()));
  await page.locator('main [name=addressLine2]').fill('');
  await page.locator('main [name=saveDetails]').tap();
  await page.locator('[name=terms]:enabled').waitFor();
  const cabinet = await page.context().newPage();
  try {
    await cabinet.goto('/cabinet');
    const profile = cabinet.locator('.cabinet-profile:visible');
    const delivery = profile.locator('.profile-address-form');
    assert.equal(await profile.locator('.profile-names [name=given]').inputValue(), 'Demo');
    assert.equal(await profile.locator('.profile-names [name=family]').inputValue(), 'Shopper');
    const contacts = profile.locator('.profile-contact');
    assert.equal(await contacts.locator('[name=phone]').inputValue(), '+14155550155');
    await contacts.locator('[name=email]').fill('other@example.test');
    await contacts.locator('[name=phone]').fill('+14155550156');
    for (const input of ['phone', 'email']) {
      await contacts.locator('form:has([name=' + input + '])').getByRole('button', {name: en.Profile.cancel}).click();
    }
    assert.equal(await contacts.locator('[name=email]').inputValue(), email);
    assert.equal(await contacts.locator('[name=phone]').inputValue(), '+14155550155');
    assert.equal(await delivery.locator('[name=addressLine1]').inputValue(), '24 Demo Street');
    assert.equal(await delivery.getByRole('button', {name: en.Profile.add}).count(), 0);
    const method = profile.locator('.profile-notification');
    assert.ok(await method.locator('[value=email]').isChecked());
    await cabinet.setViewportSize({width: 320, height: 850});
    await method.locator('label').last().tap();
    assert.ok(await method.locator('[value=phone]').isChecked());
    await method.locator('label').first().click();
    await method.locator('[value=email]').press('ArrowRight');
    await method.getByRole('button').click();
    await cabinet.locator('.profile-feedback').getByText(en.Profile.saved).waitFor();
    await cabinet.reload();
    assert.ok(await method.locator('[value=phone]').isChecked());
    for (const [href, theme, copy, width] of [['/uk/cabinet','light',uk.Profile,320],
      ['/cabinet','dark',en.Profile,768]] as const) {
      await cabinet.evaluate(value => localStorage.setItem('theme', value), theme);
      await cabinet.setViewportSize({width, height: 850});
      await cabinet.goto(href);
      await cabinet.locator('html.' + theme).waitFor();
      const street = delivery.locator('[name=addressLine1]');
      assert.equal(await street.inputValue(), '24 Demo Street');
      await snapshot(cabinet, delivery, join(artifacts, 'address-' + theme + '.png'));
      await street.fill('Temporary draft');
      await delivery.getByRole('button', {name: copy.cancel}).click();
      assert.equal(await street.inputValue(), '24 Demo Street');
      await delivery.getByRole('button', {name: copy.delete}).click();
      await delivery.locator('.profile-confirm').getByRole('button', {name: copy.cancel}).click();
      assert.ok(await delivery.locator('button').evaluateAll(buttons => buttons.every(b => b.scrollWidth <= b.clientWidth + 1)));
    }
    await cabinet.goto('/checkout');
    assert.equal(await cabinet.locator('main [name=addressLine1]').inputValue(), '24 Demo Street');
    assert.equal(await cabinet.locator('[name=savedAddress]').count(), 0);
  } finally {await cabinet.close();}
  await page.reload();
  await page.locator('[name=terms]:enabled').waitFor();
  assert.equal(await page.locator('main [name=addressLine1]').inputValue(), '24 Demo Street');
  await acknowledge(page, en.Checkout);
  assert.equal(await page.locator('[data-checkout-total]').innerText(), '$119.00');
  const [confirmed] = await Promise.all([nextQuote(page, 'confirm'), button(page, en.Checkout.place).press('Enter')]);
  assert.ok(confirmed.confirmed);
  const id = await page.locator('[data-order-id]').innerText();
  assert.match(id, /^[0-9a-f-]{36}$/);
  const receipt = await page.request.get('/checkout/success/' + id);
  assert.equal(receipt.status(), 200);
  assert.match(receipt.headers()['cache-control'], /no-store/);
  const html = await receipt.text();
  assert.ok(html.includes(id) && !html.includes('24 Demo Street'));
  assert.equal((await sql.query('SELECT method FROM "OrderNotification" WHERE "orderId"=$1', [id])).rows[0].method, 'phone');
  await page.locator('.receipt-lines').getByText('Silver · ' + en.Cart.sku.replace('{sku}', sku), {exact: true}).waitFor();
  await page.waitForFunction(() => !sessionStorage.getItem('foghorn-checkout-v1'));
  assert.equal(await page.locator('.receipt .checkout-total dd').innerText(), '$119.00');
  await snapshot(page, page.locator('.receipt .checkout-amounts'), join(artifacts, 'purchase.png'));
  await button(page, en.Auth.account).click();
  await page.getByRole('dialog').getByRole('link', {name: en.Orders.title, exact: true}).click();
  const order = page.locator('[data-order="' + id + '"]:visible');
  const pager = page.locator('.order-history:visible .cabinet-pages');
  await pager.locator('select').selectOption('8');
  await page.waitForURL('**/cabinet/orders?perPage=8');
  assert.equal(await pager.locator('button:disabled').count(), 2);
  assert.equal(await page.locator('.language-options a[hreflang=uk]').first().getAttribute('href'), '/uk/cabinet/orders?perPage=8');
  await order.locator('summary').click();
  await order.getByRole('link', {name: id, exact: true}).click();
  await page.waitForURL('**/cabinet/orders/' + id + '?perPage=8');
  assert.equal(await pager.count(), 0);
  assert.equal(await page.locator('.order-back').getAttribute('href'), '/cabinet/orders?perPage=8');
  assert.equal(await page.locator('.language-options a[hreflang=uk]').first().getAttribute('href'), '/uk/cabinet/orders/' + id + '?perPage=8');
  const line = page.locator('[data-order] .order-line-product');
  await line.locator('a[href="/p/arco-studio?sku=' + sku + '"]').waitFor();
  assert.equal(await line.locator('.order-line-meta').innerText(), 'Silver · ' + en.Cart.sku.replace('{sku}', sku));
  await checkPageFonts(page);
  await checkSidebar(page, artifacts, true);
  await deleteAfterPurchase(page, sql, id);
}

async function save(page: Page, slug: string) {
  await page.goto('/catalog?q=' + encodeURIComponent(slug.split('-')[0]));
  const card = page.locator('[data-product="' + slug + '"]');
  await card.locator('.card-wish[aria-pressed=false]:enabled').click();
  await card.locator('.card-wish[aria-pressed=true]').waitFor();
}

async function wishlistCards(page: Page, expected: string[]) {
  for (const slug of expected) await page.locator('[data-product="' + slug + '"]').waitFor();
  assert.deepEqual((await page.locator('main [data-product]').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('data-product')))).sort(), [...expected].sort());
}

async function wishlist(page: Page, email: string, artifacts: string, sql: Client) {
  const overlap = 'arco-studio', accountOnly = 'deskbeam', guestOnly = 'pulse-arc';
  await page.goto('/wishlist');
  await signIn(page, email);
  await page.goto('/p/' + accountOnly);
  await page.locator('.detail-actions .card-wish[aria-pressed=false]:enabled').click();
  await page.locator('.detail-actions .card-wish[aria-pressed=true]').waitFor();
  await save(page, overlap);
  await signOut(page);
  await save(page, overlap);
  await save(page, guestOnly);
  await page.goto('/wishlist');
  await page.reload();
  await wishlistCards(page, [overlap, guestOnly]);
  const guest = await page.evaluate(prefix => Object.entries(localStorage).filter(([key]) => key.startsWith(prefix)), wishPrefix);
  assert.equal(guest.length, 2);
  // Guest IDs beyond the first server batch remain removable on the last page.
  const extra = await page.evaluate(prefix => {
    const ids = Array.from({length: 199}, () => crypto.randomUUID()).sort();
    for (const id of ids) localStorage.setItem(prefix + id + '.fixture', '1');
    return ids;
  }, wishPrefix);
  await page.goto('/wishlist?perPage=8&page=26&sort=price-desc');
  await page.locator('[data-saved-id="' + extra.at(-1) + '"]').waitFor();
  assert.equal(await page.locator('main [data-saved-id]').count(), 1);
  await page.locator('main [data-saved-id] button').click();
  await page.locator('.cabinet-pages [aria-current=page] > [aria-hidden=true]').filter({hasText: /^25$/}).waitFor();
  await page.evaluate(({prefix, ids}) => {
    for (const id of ids) localStorage.removeItem(prefix + id + '.fixture');
  }, {prefix: wishPrefix, ids: extra});
  await page.goto('/wishlist');
  await wishlistCards(page, [overlap, guestOnly]);
  await signIn(page, email);
  const union = [overlap, accountOnly, guestOnly];
  await wishlistCards(page, union);
  const stored = async () => (await sql.query(`SELECT p.slug, w."createdAt" FROM "WishlistItem" w
    JOIN "Product" p ON p.id=w."productId" JOIN "Customer" c ON c.id=w."customerId"
    JOIN "User" u ON u.id=c."userId" WHERE u.email=$1 ORDER BY p.slug`, [email])).rows;
  const first = await stored();
  assert.deepEqual(first.map(r => r.slug), [...union].sort());
  await page.waitForFunction(prefix => !Object.keys(localStorage).some(k => k.startsWith(prefix)), wishPrefix);
  // Replay the original browser journal as if the merge acknowledgement was lost.
  await page.evaluate(entries => {for (const [key, value] of entries) localStorage.setItem(key, value);}, guest);
  await page.reload();
  await wishlistCards(page, union);
  await page.waitForFunction(prefix => !Object.keys(localStorage).some(k => k.startsWith(prefix)), wishPrefix);
  assert.deepEqual(await stored(), first);
  await checkCabinetCollections(page, email, artifacts, sql);
  const other = await page.context().newPage();
  await other.goto('/wishlist');
  await wishlistCards(other, union);
  await signOut(page);
  for (const tab of [page, other]) {
    await tab.locator('#wishlist-empty').waitFor();
    assert.equal(await tab.locator('main [data-product]').count(), 0);
    assert.equal(await tab.evaluate(prefix => Object.keys(localStorage).some(key => key.startsWith(prefix)), wishPrefix), false);
  }
  await other.reload();
  await other.locator('#wishlist-empty').waitFor();
  await snapshot(other, other.locator('section[aria-labelledby="wishlist-empty"]'), join(artifacts, 'signed-out-wishlist.png'));
  assert.deepEqual(await stored(), first);
  await save(page, guestOnly);
  await page.goto('/wishlist');
  await button(page, en.Wishlist.clear).click();
  await page.getByRole('alertdialog').getByRole('button', {name: en.Wishlist.clear}).click();
  await page.locator('#wishlist-empty').waitFor();
  await signIn(page, email);
  await wishlistCards(page, union);
  await button(page, en.Wishlist.clear).click();
  await page.getByRole('alertdialog').getByRole('button', {name: en.Wishlist.clear}).click();
  await page.locator('#wishlist-empty').waitFor();
  assert.deepEqual(await stored(), []);
}

function nextQuote(page: Page, kind: string) {
  return page.waitForResponse(r => r.url().endsWith('/api/checkout/quote') && r.request().postDataJSON()?.kind === kind)
    .then(async response => {
      assert.equal(response.status(), 200);
      assert.match(response.headers()['cache-control'], /no-store/);
      if (kind === 'confirm') {
        const sent = response.request().postDataJSON();
        assert.equal(sent.terms, true);
        assert.equal(sent.privacy, true);
      }
      return await response.json() as QuoteView;
    });
}

async function expiry(page: Page, email: string, artifacts: string, sql: Client) {
  await page.goto('/catalog?q=Deskbeam');
  await signIn(page, email);
  // A failed account read must offer retry without presenting an empty basket.
  const catalog = '**/catalog?*';
  await page.route(catalog, route => route.request().headers()['next-action']
    ? route.fulfill({status: 503, body: 'Temporarily unavailable'}) : route.continue());
  try {
    await page.reload();
    await page.getByRole('button', {name: en.ProductCard.retryCart, exact: true}).first().waitFor();
    await page.locator('header .header-cart').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('alert').filter({hasText: en.Cart.failed}).waitFor();
    assert.equal(await dialog.locator('[data-cart-empty]').count(), 0);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state: 'hidden'});
  } finally {await page.unroute(catalog);}
  await page.getByRole('button', {name: en.ProductCard.retryCart, exact: true}).first().click();
  await page.locator('header .header-cart').click();
  const cart = page.getByRole('dialog');
  await cart.locator('[data-cart-empty]').filter({hasText: en.Cart.empty}).waitFor();
  assert.equal(await cart.getByRole('alert').count(), 0);
  await page.keyboard.press('Escape');
  const card = page.locator('main .product-grid:visible [data-product="deskbeam"] .card-cart-action:enabled');
  await card.waitFor();

  // Keep the server session and account cart usable when guest IndexedDB is denied.
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function(name, ...args) {
      if (name === 'foghorn-guest-cart' && sessionStorage.getItem('deny-guest-storage')) {
        throw new DOMException('Guest storage unavailable', 'SecurityError');
      }
      return open.call(this, name, ...args);
    };
  });
  await page.evaluate(() => sessionStorage.setItem('deny-guest-storage', '1'));
  await page.reload();
  await card.click();
  await card.and(page.locator('[aria-pressed=true]')).waitFor();

  await page.evaluate(() => sessionStorage.removeItem('deny-guest-storage'));
  const variantSku = 'FB-ARS-SLV';
  await page.goto('/uk/p/arco-studio?sku=' + variantSku);
  await page.locator('input[value="' + variantSku + '"]:checked').waitFor({state: 'attached'});
  await addSelectedSku(page);
  await page.goto('/uk/cart');
  await page.reload();
  for (const sku of ['FB-DBM-STD', variantSku]) {
    const row = page.locator('main [data-cart-line]').filter({hasText: sku});
    await row.waitFor();
    assert.equal(await row.locator('.cart-stepper span').innerText(), '1');
  }
  const lines = await sql.query(`SELECT v.sku, l.quantity FROM "CartLine" l
    JOIN "ProductVariant" v ON v.id=l."variantId" JOIN "Customer" c ON c.id=l."customerId"
    JOIN "User" u ON u.id=c."userId" WHERE u.email=$1 ORDER BY v.sku`, [email]);
  assert.deepEqual(lines.rows, [{sku: variantSku, quantity: 1}, {sku: 'FB-DBM-STD', quantity: 1}]);

  await page.goto('/p/arco-studio?sku=' + variantSku);
  await page.locator('.detail-purchase[aria-pressed=true]:visible').first().click();
  await page.locator('.detail-purchase[aria-pressed=false]:visible').first().waitFor();
  const [usd] = await Promise.all([nextQuote(page, 'review'), page.goto('/checkout')]);
  assert.deepEqual(usd.total, {currency: 'USD', minor: '5500'});
  await page.locator('header .language-trigger').click();
  const [uah] = await Promise.all([nextQuote(page, 'review'), page.locator('header a[hreflang=uk]:visible').click()]);
  assert.equal(uah.reason, 'localeChanged');
  assert.deepEqual(uah.total, {currency: 'UAH', minor: '220000'});
  const [original] = await Promise.all([nextQuote(page, 'edit'), address(page, email, uk.Checkout)]);
  assert.equal(Date.parse(original.expiresAt) - Date.parse(original.issuedAt), 900_000);
  assert.deepEqual(original.total, {currency: 'UAH', minor: '240000'});
  // A reload may restore choices for this exact quote. Older tabs had no revision binding.
  await page.reload();
  await page.locator('[name=terms]:enabled').waitFor();
  assert.ok(await button(page, uk.Checkout.place).isEnabled());
  await page.evaluate(() => {
    const key = 'foghorn-checkout-v1';
    const draft = JSON.parse(sessionStorage.getItem(key)!);
    delete draft.acceptedFor;
    sessionStorage.setItem(key, JSON.stringify(draft));
  });
  await page.reload();
  await acknowledge(page, uk.Checkout);
  assert.equal(await page.locator('main [name=addressLine1]').inputValue(), '24 Demo Street');
  // A new FX version changes the next offer. The current offer keeps its locked rate until expiry.
  await sql.query('INSERT INTO "ExchangeRate" ("usdToUah") VALUES (41)');
  await sql.query("UPDATE e2e_clock SET offset_by = interval '15 minutes'");
  const [fresh] = await Promise.all([nextQuote(page, 'confirm'), button(page, uk.Checkout.place).click()]);
  assert.equal(fresh.reason, 'expired');
  assert.equal(fresh.confirmed, false);
  assert.notEqual(fresh.id, original.id);
  assert.deepEqual(fresh.total, {currency: 'UAH', minor: '246000'});
  await page.locator('.checkout-status').filter({hasText: uk.Checkout.expired}).waitFor();
  await checkToast(page, 'warning', uk.Checkout.expired, artifacts, 'expired-quote');
  const expectedTotal = '2\u00a0460,00\u00a0' + ukCurrency.UAH;
  assert.equal(await page.locator('[data-checkout-total]').textContent(), expectedTotal);
  await snapshot(page, page.locator('.checkout-amounts'), join(artifacts, 'renewed-quote.png'));
  const orders = async () => (await sql.query(`SELECT o.id FROM "Order" o JOIN "Customer" c ON c.id=o."customerId"
    JOIN "User" u ON u.id=c."userId" WHERE u.email=$1`, [email])).rows;
  assert.equal((await orders()).length, 0);
  await acknowledge(page, uk.Checkout);

  const signature = (request: Request) => ({key: request.headers()['idempotency-key'], body: request.postDataJSON()});
  // Pause the original browser response after the server commits and before checkout receives it.
  const session = await page.context().newCDPSession(page);
  const endpoint = new URL('/api/checkout', page.url()).href;
  let attempt: ReturnType<typeof signature>;
  let committedId: string;
  try {
    await session.send('Fetch.enable', {patterns: [{urlPattern: endpoint, requestStage: 'Response'}]});
    const pausedResponse = new Promise<{requestId: string; responseStatusCode?: number}>((resolve, reject) => {
      session.once('Fetch.requestPaused', resolve);
      AbortSignal.timeout(20_000).addEventListener('abort', () => reject(new Error('Checkout response did not arrive.')), {once: true});
    });
    const [request, paused] = await Promise.all([
      page.waitForRequest(r => r.url() === endpoint && r.method() === 'POST'),
      pausedResponse,
      button(page, uk.Checkout.place).click()
    ]);
    assert.equal(paused.responseStatusCode, 201);
    attempt = signature(request);
    const body = await session.send('Fetch.getResponseBody', {requestId: paused.requestId});
    committedId = JSON.parse(body.base64Encoded ? Buffer.from(body.body, 'base64').toString('utf8') : body.body).orderId;
    assert.ok(committedId && attempt.key);
    await session.send('Fetch.failRequest', {requestId: paused.requestId, errorReason: 'Failed'});
  } finally {await session.detach();}
  await page.locator('.checkout-status').filter({hasText: uk.Checkout.recover}).waitFor();
  assert.equal(attempt.body.quoteId, fresh.id);
  assert.deepEqual(await orders(), [{id: committedId}]);
  await page.reload();
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/checkout') && r.request().method() === 'POST'),
    button(page, uk.Checkout.retry).click()
  ]);
  assert.equal(response.status(), 200);
  assert.deepEqual(signature(response.request()), attempt);
  assert.match(response.headers()['cache-control'], /no-store/);
  assert.deepEqual(await response.json(), {orderId: committedId});
  assert.equal(await page.locator('[data-order-id]').innerText(), committedId);
  assert.equal(await page.locator('.receipt .checkout-total dd').textContent(), expectedTotal);
  assert.deepEqual(await orders(), [{id: committedId}]);
  await checkCabinet(page, artifacts);
}

async function checkCabinet(page: Page, artifacts: string) {
  await page.goto('/cabinet');
  const names = page.locator('.profile-names');
  await names.locator('[name=given]').fill('Alex');
  await names.locator('[name=family]').fill('Shopper');
  await names.getByRole('button').click();
  await page.locator('.profile-nav').getByText('Alex Shopper').waitFor();
  for (const [prefix, copy] of [['', en], ['/uk', uk]] as const) {
    for (const tab of ['profile', 'orders']) {
      await page.goto(prefix + '/cabinet' + (tab === 'orders' ? '/orders' : ''));
      const panel = page.locator(tab === 'orders' ? '.order-history:visible' : '.cabinet-profile:visible');
      await panel.locator('.profile-nav [aria-current=page]').waitFor();
      if (tab === 'orders') {
        await panel.locator('summary').press('Enter');
        await panel.getByRole('button', {name: copy.Orders.cancelOrder, exact: true}).waitFor();
      } else {
        await checkMiddleName(panel, copy.Checkout.middle);
        const note = panel.locator('#demo-data-profile');
        await note.getByText(copy.DemoData.profile, {exact: true}).waitFor();
        assert.equal(await note.locator('a').getAttribute('href'), prefix + '/privacy-policy');
        assert.ok(await note.evaluate(el => el.getBoundingClientRect().bottom <= document.querySelector('.profile-names')!.getBoundingClientRect().top));
        const address = panel.locator('#demo-data-address');
        await address.getByText(copy.DemoData.address, {exact: true}).waitFor();
        await panel.locator('[aria-describedby="demo-data-address"] select:visible').waitFor();
        assert.ok(await address.evaluate(el => el.getBoundingClientRect().bottom <= document.querySelector('.profile-address-form select')!.getBoundingClientRect().top));
        assert.equal(await panel.locator('[name=addressLine1]').inputValue(), '24 Demo Street');
        await panel.locator('[name=city]').fill('Demo City');
      }
      await checkPageFonts(page);
      for (const theme of ['light', 'dark']) {
        const toggle = page.getByRole('button', {name: theme === 'dark' ? copy.Home.switchToDark : copy.Home.switchToLight});
        if (await toggle.isVisible()) await toggle.click();
        await page.locator('html.' + theme).waitFor();
        if (tab === 'profile') {
          await checkSelection(panel.locator('[name=middle]'));
          await checkCancel(panel.getByRole('button', {name: copy.Profile.cancel, exact: true}));
        } else {
          await checkCancel(panel.getByRole('button', {name: copy.Orders.cancelOrder, exact: true}));
          await panel.locator('.order-grand-total dd').waitFor();
          assert.equal(await panel.locator('.order-stats strong').innerText(), await panel.locator('.order-grand-total dd').innerText());
          const card = panel.locator('.order-card[open]').first();
          const surfaces = await card.evaluate(el => [el, ...el.querySelectorAll('.order-stage, .order-lines, .order-detail-grid > section')]
            .map(node => getComputedStyle(node).backgroundColor));
          assert.deepEqual(surfaces, Array(5).fill(theme === 'dark' ? 'rgb(31, 32, 44)' : 'rgb(244, 246, 248)'));
        }
        for (const width of [320, 390, 535, 536, 639, 640, 767, 768, 960, 1265, 1440]) {
          await page.setViewportSize({width, height: 1650});
          const fits = await panel.evaluate(root => document.documentElement.scrollWidth <= innerWidth &&
            [...root.querySelectorAll('button, .profile-nav a, input, select')].every(el =>
              el.getBoundingClientRect().right <= innerWidth && el.getBoundingClientRect().left >= 0 &&
              (el.tagName !== 'BUTTON' || el.scrollWidth <= el.clientWidth + 1)));
          assert.ok(fits, [prefix, tab, theme, width].join(' '));
          if (prefix && (width === 390 || width === 1265)) {
            await page.evaluate(() => window.scrollTo(0, 0));
            await snapshot(page, panel, join(artifacts, 'cabinet-' + tab + '-' + theme + '-' + width + '.png'));
          }
        }
      }
    }
  }
  await page.setViewportSize({width: 320, height: 850});
  await button(page, uk.Orders.cancelOrder).click();
  await checkCancel(button(page, uk.Orders.keepOrder));
  await button(page, uk.Orders.keepOrder).click();
  await button(page, uk.Orders.cancelOrder).click();
  await button(page, uk.Orders.confirmCancel).click();
  await page.locator('.order-status-dot[data-stage=CANCELLED]').waitFor();
  await page.reload();
  await page.locator('.order-history summary').click();
  assert.equal(await button(page, uk.Orders.cancelOrder).count(), 0);
  const reorder = button(page, uk.Orders.reorder);
  const product = page.locator('.order-card[open] .order-line-product a').first();
  const href = await product.getAttribute('href');
  const linkStyle = (node: Element) => {
    const style = getComputedStyle(node);
    return [style.color, style.fontWeight, style.lineHeight];
  };
  const titleStyle = await product.evaluate(linkStyle);
  await reorder.click();
  const cart = page.locator('.cart-modal');
  const added = cart.locator('[data-cart-name]').first();
  await added.waitFor();
  assert.equal(await cart.locator('.cart-refresh, a[href$="/cart"]').count(), 0);
  assert.equal(await added.getAttribute('href'), href);
  assert.deepEqual(await added.evaluate(linkStyle), titleStyle);
  assert.equal(await page.locator('.order-reorder :is(a, ul, p)').count(), 0);
  await page.keyboard.press('Escape');
  await cart.waitFor({state: 'hidden'});
  await reorder.and(page.locator(':focus')).waitFor();
}

async function cabinetPages(page: Page, email: string, artifacts: string, sql: Client) {
  await checkAccountPages(page, email, artifacts, sql, signIn);
}

async function runRecovery(browser: Browser, origin: string, sql: Client, nonce: string, artifacts: string) {
  const context = await browser.newContext({baseURL: origin, ...browserProfile, hasTouch: true});
  context.setDefaultTimeout(16000);
  try {
    const page = await context.newPage();
    const email = 'recovery-' + nonce + '@example.test';
    await page.goto('/p/deskbeam');
    await signIn(page, email);
    await addSelectedSku(page);
    await checkCheckoutRecovery(page, sql, artifacts, email,
      () => address(page, email, en.Checkout), copy => acknowledge(page, copy));
    console.log('PASSED checkout-recovery');
  } finally {await context.close();}
}

// Run after shopping journeys. The catalog changes stay inside the runner's disposable database.
export async function runFreshness(browser: Browser, origin: string, sql: Client, nonce: string) {
  assert.equal(origin, 'http://localhost:3146');
  await checkSeededRendering();
  const pages: Page[] = [];
  try {
    for (const width of [1440, 320, 768]) {
      const page = await browser.newPage({baseURL: origin, ...browserProfile, viewport: {width, height: 900}, hasTouch: width === 320});
      page.setDefaultTimeout(15000);
      pages.push(page);
    }
    await checkPrivateViews(pages, sql, nonce, signIn, signOut);
    await checkPublicFreshness(pages[2], sql);
    console.log('PASSED response-freshness');
  } finally {await Promise.all(pages.map(page => page.close()));}
  await checkIndexing(browser, origin, sql);
}

export async function runJourneys(browser: Browser, origin: string, sql: Client, nonce: string, artifacts: string, transitionsOnly = false) {
  for (const [name, journey] of [['cabinet-pages', cabinetPages], ['product-detail', checkProductDetail], ['product-filters', checkProductFilters], ['product-carousels', checkProductRails], ['catalog-navigation', checkCatalogTouch], ['auth-dialogs', checkAuthDialogs], ['catalog-to-order', purchase], ['wishlist-transfer', wishlist], ['expired-quote-retry', expiry]] as const) {
    if (transitionsOnly && !['auth-dialogs', 'catalog-to-order', 'expired-quote-retry'].includes(name)) continue;
    const context = await browser.newContext({baseURL: origin, ...browserProfile,
      hasTouch: ['product-filters', 'catalog-to-order', 'auth-dialogs', 'catalog-navigation', 'expired-quote-retry'].includes(name)});
    try {
      if (name === 'product-carousels' || name === 'product-detail') {
        const phone = await browser.newPage({baseURL: origin, ...browserProfile, hasTouch: true});
        phone.setDefaultTimeout(15000);
        try {
          if (name === 'product-detail') await checkTouchDetail(phone, artifacts);
          else await checkTouchRail(phone, artifacts);
        } finally {await phone.close();}
      }
      if (name === 'auth-dialogs' || name === 'catalog-navigation') {
        const desktop = await browser.newPage({baseURL: origin, ...browserProfile});
        desktop.setDefaultTimeout(15000);
        try {
          if (name === 'auth-dialogs') await compareDialogs(desktop, artifacts);
          else await compareCatalog(desktop, artifacts);
        } finally {await desktop.close();}
      }
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const email = name + '-' + nonce + '@example.test';
      await journey(page, email, artifacts, sql);
      console.log('PASSED ' + name);
    } catch (error) {
      throw new Error('Failed ' + name, {cause: error});
    } finally {await context.close();}
  }
  await runRecovery(browser, origin, sql, nonce, artifacts);
  if (transitionsOnly) return;
  await runFreshness(browser, origin, sql, nonce);
}
