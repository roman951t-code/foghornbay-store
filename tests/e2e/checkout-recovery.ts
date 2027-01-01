import assert from 'node:assert/strict';
import {join} from 'node:path';
import type {Client} from 'pg';
import type {Page, Request, Route} from 'playwright-core';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import {checkoutWaitMs} from '../../src/lib/checkout-deadline';
import {rehearseIncident} from './incident-response';

const order = '**/api/checkout';
const quote = '**/api/checkout/quote';
const signature = (request: Request) => ({key: request.headers()['idempotency-key'], body: request.postDataJSON()});

async function pause(page: Page, target: string) {
  const held = Promise.withResolvers<Route>();
  await page.route(target, route => held.resolve(route), {times: 1});
  AbortSignal.timeout(16000).addEventListener('abort', () => held.reject(new Error('Missing checkout request')), {once: true});
  return held;
}

async function recovery(page: Page, label: string, message: string, path?: string) {
  const summary = page.locator('.checkout-summary');
  const action = summary.getByRole('button', {name: label, exact: true});
  await summary.getByRole('status').filter({hasText: message}).waitFor({timeout: checkoutWaitMs + 4000});
  await action.and(page.locator(':enabled:focus')).waitFor();
  assert.equal(await action.getAttribute('aria-describedby'), 'checkout-status');
  assert.ok(await action.evaluate(button => button.scrollWidth <= button.clientWidth + 1));
  if (path) {
    const status = await summary.getByRole('status').boundingBox();
    const button = await action.boundingBox();
    assert.ok(status && button);
    assert.ok(await action.evaluate(node => {
      const box = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }));
    const clip = {x: button.x - 8, y: status.y - 8, width: button.width + 16, height: button.y + button.height - status.y + 16};
    await page.screenshot({path, clip, animations: 'disabled'});
  }
  return action;
}

export async function checkCheckoutRecovery(page: Page, sql: Client, artifacts: string, email: string,
  enterDetails: () => Promise<void>, accept: (copy: typeof en.Checkout) => Promise<void>) {
  const effects = async () => (await sql.query(`SELECT
    (SELECT stock FROM "ProductVariant" WHERE sku='FB-DBM-STD') AS stock,
    (SELECT count(*)::int FROM "CartLine" WHERE "customerId"=c.id) AS lines,
    count(o.id)::int AS orders, count(n."orderId")::int AS notices,
    count(q."couponCode")::int AS uses
    FROM "Customer" c JOIN "User" u ON u.id=c."userId"
    LEFT JOIN "Order" o ON o."customerId"=c.id LEFT JOIN "CheckoutQuote" q ON q.id=o."quoteId"
    LEFT JOIN "OrderNotification" n ON n."orderId"=o.id WHERE u.email=$1 GROUP BY c.id`, [email])).rows[0];
  const before = await effects();
  assert.equal(before.lines, 1);
  const stalled = await pause(page, quote);
  await page.goto('/checkout');
  const heldQuote = await stalled.promise;
  const refresh = await recovery(page, en.Checkout.refresh, en.Checkout.quoteTimeout);
  await heldQuote.abort('failed');
  await refresh.press('Enter');
  await page.locator('.checkout-lines li').first().waitFor();
  await enterDetails();

  // Hold the request before placement. A duplicate submit must not create a second key.
  const blocked = await pause(page, order);
  let submissions = 0;
  page.on('request', request => { if (request.url().endsWith('/api/checkout')) submissions++; });
  await page.getByRole('button', {name: en.Checkout.place}).press('Enter');
  const initial = await blocked.promise;
  const original = signature(initial.request());
  await page.locator('form.checkout-layout').evaluate((form: HTMLFormElement) => form.requestSubmit());
  const retry = await recovery(page, en.Checkout.retry, en.Checkout.recover, join(artifacts, 'checkout-retry-light.png'));
  assert.equal(submissions, 1);
  await initial.abort('failed');
  assert.ok(await page.locator('main [name=given]').isDisabled());
  assert.deepEqual(await effects(), before);

  // Neither an authorization error nor an unmarked conflict proves non-commit.
  for (const [status, code] of [[403, 'FORBIDDEN'], [409, 'CART_CHANGED']] as const) {
    await page.route(order, route => route.fulfill({status, json: {code, message: en.CheckoutErrors[code]}}), {times: 1});
    const [attempt] = await Promise.all([page.waitForRequest(order), retry.click()]);
    assert.deepEqual(signature(attempt), original);
    await recovery(page, en.Checkout.retry, status === 403 ? en.CheckoutErrors.FORBIDDEN : en.Checkout.recover);
    assert.ok(await page.locator('main [name=given]').isDisabled());
  }
  const other = await page.context().newPage();
  try {
    const [changed] = await Promise.all([other.waitForResponse(quote), other.goto('/uk/checkout')]);
    assert.equal((await changed.json()).reason, 'localeChanged');
  } finally {await other.close();}
  const [released] = await Promise.all([page.waitForResponse(order), retry.press('Enter')]);
  assert.deepEqual(signature(released.request()), original);
  assert.equal(released.status(), 409);
  assert.equal(released.headers()['x-checkout-outcome'], 'not-placed');
  const review = await recovery(page, en.Checkout.refresh, en.CheckoutErrors.QUOTE_SUPERSEDED);
  assert.deepEqual(await effects(), before);
  assert.equal(await page.locator('main [name=addressLine1]').inputValue(), '24 Demo Street');
  await review.click();
  await accept(en.Checkout);
  await page.locator('#checkout-code').fill('DEMO10');
  await page.locator('#checkout-code').press('Enter');
  await page.locator('.checkout-applied').getByText('DEMO10').waitFor();

  // Keep the committed response out of the UI until after the deadline.
  await page.setViewportSize({width: 320, height: 820});
  await page.evaluate(() => localStorage.setItem('theme', 'dark'));
  await page.goto('/uk/checkout');
  await page.locator('html.dark .checkout-applied').getByText('DEMO10').waitFor();
  await accept(uk.Checkout);
  const delayed = await pause(page, order);
  await page.getByRole('button', {name: uk.Checkout.place}).tap();
  const heldOrder = await delayed.promise;
  const committed = await heldOrder.fetch();
  assert.equal(committed.status(), 201);
  const receipt = await committed.json();
  const placed = signature(heldOrder.request());
  assert.notEqual(placed.key, original.key);
  await recovery(page, uk.Checkout.retry, uk.Checkout.recover, join(artifacts, 'checkout-retry-dark.png'));
  await rehearseIncident(page, sql, email, placed.key);
  await heldOrder.fulfill({response: committed});
  await page.reload();
  const recover = await recovery(page, uk.Checkout.retry, uk.Checkout.recover);
  // A second open tab has the same pending request. Expire its session after recovery.
  const [duplicate] = await Promise.all([page.waitForEvent('popup'), page.evaluate(() => { window.open('/uk/checkout'); })]);
  const retryAfterExpiry = await recovery(duplicate, uk.Checkout.retry, uk.Checkout.recover);
  await page.bringToFront();
  const [response] = await Promise.all([page.waitForResponse(order), recover.tap()]);
  assert.deepEqual(signature(response.request()), placed);
  assert.equal(response.status(), 200);
  assert.deepEqual(await response.json(), receipt);
  assert.equal(await page.locator('[data-order-id]').innerText(), receipt.orderId);
  const expired = await sql.query(`UPDATE "Session" SET "expiresAt"=CURRENT_TIMESTAMP
    WHERE "userId"=(SELECT id FROM "User" WHERE email=$1)`, [email]);
  assert.ok(expired.rowCount);
  const [denied] = await Promise.all([duplicate.waitForResponse(order), retryAfterExpiry.press('Enter')]);
  assert.equal(denied.status(), 401);
  assert.equal(denied.headers()['x-checkout-outcome'], undefined);
  await duplicate.locator('.checkout-login').waitFor();
  assert.equal(await duplicate.locator('[data-order-id], main [name=given]').count(), 0);
  assert.equal(await duplicate.evaluate(() => sessionStorage.getItem('foghorn-checkout-v1') === null), true);
  assert.deepEqual(await effects(), {stock: before.stock - 1, lines: 0, orders: 1, notices: 1, uses: 1});
}
