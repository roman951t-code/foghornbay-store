import assert from 'node:assert/strict';
import type {Browser, Page} from 'playwright-core';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import {checkInitialRendering} from './initial-render';
import {browserProfile, signIn} from './journeys';

const locales = [['/uk', uk], ['', en]] as const;

async function checkDocuments(page: Page) {
  const robots = await page.request.get('/robots.txt');
  assert.equal(robots.status(), 200);
  const rules = await robots.text();
  assert.match(rules, /^Allow: \/$/m);
  for (const [prefix] of locales) {
    assert.ok(rules.includes('Disallow: ' + prefix + '/checkout'));
    const article = await page.request.get(prefix + '/faq');
    assert.equal(article.status(), 200);
    // A locale switch can update the preference, never the shopper session.
    for (const header of article.headersArray().filter(h => h.name.toLowerCase() === 'set-cookie')) {
      assert.ok(header.value.split(';')[0] === 'NEXT_LOCALE=' + (prefix ? 'uk' : 'en'), 'Unexpected article cookie');
    }
    assert.ok(article.headers()['cache-control'].includes('s-maxage=60'));
    const articlePolicy = article.headers()['content-security-policy'];
    assert.ok(articlePolicy && !articlePolicy.includes("'nonce-"));
    const html = await article.text();
    assert.ok(html.includes('<summary'));
    assert.ok(html.includes('\\"Auth\\":'), 'Expected localized authentication in the article shell');
    for (const key of ['AuthEmail', 'Checkout', 'CheckoutErrors', 'DemoData', 'Newsletter', 'PersonalHome', 'Listing']) {
      assert.ok(!html.includes('\\"' + key + '\\":'), 'Unexpected article messages for ' + key);
    }
    const home = await page.request.get(prefix || '/');
    assert.equal(home.status(), 200);
    const source = await home.text();
    assert.ok(source.includes('data-product="') && source.includes('class="card-prices"'));
    const policy = home.headers()['content-security-policy'];
    assert.ok(policy.includes("'nonce-") && policy.includes("'strict-dynamic'"));
    const privatePage = await page.request.get(prefix + '/checkout');
    assert.ok(privatePage.headers()['cache-control'].includes('no-store'));
    assert.ok(privatePage.headers()['x-robots-tag'].includes('noindex'));
    const missing = await page.request.get(prefix + '/p/missing.model');
    assert.equal(missing.status(), 404);
    assert.ok(missing.headers()['x-robots-tag'].includes('noindex'));
  }
}

async function checkAccountError(page: Page, copy: typeof en) {
  // An empty provider response exercises the localized error without sending a code.
  const endpoint = '**/api/auth/email-otp/send-verification-otp';
  await page.route(endpoint, route => route.fulfill({status: 204}), {times: 1});
  await page.locator('header').getByRole('button', {name: copy.Auth.signin, exact: true}).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', {name: copy.Auth.emailCode, exact: true}).click();
  await dialog.locator('[name=email]').fill('delivery@example.test');
  await dialog.locator('[name=consent]').check();
  await dialog.getByRole('button', {name: copy.Auth.sendCode}).click();
  await dialog.locator('[role=alert]:focus').filter({hasText: copy.Auth.errors.unavailable}).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({state: 'hidden'});
}

export async function checkClientMessages(browser: Browser, origin: string, nonce: string) {
  const page = await browser.newPage({...browserProfile, baseURL: origin});
  page.setDefaultTimeout(10_000);
  const failures: string[] = [];
  page.on('pageerror', () => failures.push('pageerror'));
  page.on('console', event => {
    if (event.type() === 'error' || /MISSING_MESSAGE|hydration/i.test(event.text())) failures.push('console');
  });
  try {
    await checkDocuments(page);
    await checkInitialRendering(page);
    for (const [prefix, copy] of locales) {
      await page.goto(prefix + '/faq');
      await checkAccountError(page, copy);
      await page.goto(prefix + '/checkout');
      await page.locator('.checkout-guest').getByText(copy.Checkout.signIn).waitFor();
    }
    await page.goto('/');
    await signIn(page, 'messages-' + nonce + '@example.test');
    for (const [prefix, copy] of locales) {
      await page.goto(prefix + '/cabinet');
      const menu = page.getByRole('navigation', {name: copy.Profile.account, exact: true});
      await menu.waitFor();
      const documentRoot = await page.locator('html').elementHandle();
      for (const path of ['/cabinet/orders', '/cabinet/feedback', '/wishlist', '/cabinet/reviewed', '/cabinet/sessions', '/cabinet']) {
        const destination = menu.locator('a[href="' + prefix + path + '"]');
        await destination.click();
        await menu.locator('a[aria-current=page][href="' + prefix + path + '"]').waitFor();
        assert.ok(await documentRoot.evaluate(node => node === document.documentElement), 'Expected client navigation to ' + path);
        const text = await page.locator('main').evaluate(node => [node.textContent,
          ...[...node.querySelectorAll('[aria-label]')].map(el => el.getAttribute('aria-label'))].join(' '));
        const missing = Object.keys(en).filter(key => new RegExp('\\b' + key + '\\.[a-zA-Z]').test(text));
        assert.deepEqual(missing, [], 'Untranslated namespace on ' + path + ' ' + missing.join(', '));
      }
    }
    assert.deepEqual(failures, []);
    console.log('PASSED localized documents, delayed FAQ, guest errors and account navigation');
  } finally {await page.close();}
}
