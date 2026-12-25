import assert from 'node:assert/strict';
import {join} from 'node:path';
import type {Locator, Page} from 'playwright-core';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';

function luminance(rgb: string) {
  const [r, g, b] = rgb.match(/\d+/g)!.map(value => {
    const c = Number(value) / 255;
    return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b;
}

export async function checkToast(page: Page, kind: string, text: string, artifacts: string, capture: string) {
  const notice = page.locator('.store-toast[data-kind="' + kind + '"]').filter({hasText: text});
  await notice.waitFor();
  assert.equal(await page.locator('.store-toast[data-kind]').count(), 1);
  const colors = await notice.evaluate(el => {
    const style = getComputedStyle(el);
    return {dark: document.documentElement.classList.contains('dark'), surface: style.backgroundColor,
      text: style.color, icon: getComputedStyle(el.querySelector('svg')!).color, close: getComputedStyle(el.querySelector('button')!).color};
  });
  const surface = luminance(colors.surface);
  assert.ok(colors.dark ? surface > .8 : surface < .1, 'Toast should contrast with the page theme');
  for (const role of ['text', 'icon', 'close'] as const) {
    const ink = luminance(colors[role]);
    const contrast = (Math.max(ink, surface) + .05) / (Math.min(ink, surface) + .05);
    assert.ok(contrast >= (role === 'text' ? 4.5 : 3), capture + ' toast contrast for ' + role);
  }
  assert.ok(await notice.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.left >= 15 && rect.right <= innerWidth - 15 && rect.top >= 0 && rect.bottom <= innerHeight &&
      el.scrollWidth <= el.clientWidth && getComputedStyle(el).position === 'fixed';
  }));
  await notice.screenshot({path: join(artifacts, 'toast-' + capture + '.png'), animations: 'disabled'});
  return notice;
}

export async function checkRepeatedWishes(page: Page, history: Locator, artifacts: string) {
  const card = history.locator('[data-product="pulse-arc"]');
  const heart = card.locator('.card-wish');
  await heart.click();
  await page.locator('.store-toast[data-kind=success] [role=status]').filter({hasText: uk.Toast.wishAdded}).waitFor();
  await heart.click();
  const info = await checkToast(page, 'info', uk.Toast.wishRemoved, artifacts, 'wishlist');
  assert.ok(!(await info.innerText()).includes(uk.Toast.wishAdded));
  await heart.focus();
  const close = info.getByRole('button', {name: uk.Toast.dismiss});
  await close.focus();
  await page.keyboard.press('Escape');
  await info.waitFor({state: 'hidden'});
  assert.ok(await heart.evaluate(el => el === document.activeElement));
}

async function timeNotice(page: Page, button: Locator, text: string, capture: string, artifacts: string) {
  await button.click();
  const live = page.locator('.store-toast[data-kind=success] [role=status]').filter({hasText: text});
  await live.waitFor();
  const started = await page.evaluate(() => performance.now());
  await checkToast(page, 'success', text, artifacts, capture);
  await live.waitFor({state: 'hidden', timeout: 8000});
  const ms = await page.evaluate(() => performance.now()) - started;
  assert.ok(ms >= 4500 && ms < 6500, 'Five-second ' + capture + ' notification lasted ' + ms + ' ms');
  console.log(capture + ' notification observed for ' + Math.round(ms) + ' ms');
}

export async function checkSubscription(page: Page, panel: Locator, artifacts: string) {
  const t = en.Newsletter;
  const subscribe = panel.getByRole('button', {name: t.subscribe, exact: true});
  const unsubscribe = panel.getByRole('button', {name: t.unsubscribe, exact: true});
  await page.setViewportSize({width: 320, height: 720});
  await timeNotice(page, subscribe, t.on, 'subscribed', artifacts);
  await unsubscribe.waitFor();
  await page.reload();
  await page.setViewportSize({width: 1440, height: 900});
  await page.getByRole('button', {name: en.Home.switchToLight}).click();
  await page.locator('html.light').waitFor();
  await timeNotice(page, unsubscribe, t.off, 'unsubscribed', artifacts);
  await panel.getByText(t.off).waitFor();
  await page.reload();
  await subscribe.waitFor();

  const url = page.url();
  await page.route(url, route => route.request().headers()['next-action']
    ? route.fulfill({status: 503, body: 'Temporarily unavailable'}) : route.continue());
  try {
    await subscribe.click();
    const error = await checkToast(page, 'error', t.failed, artifacts, 'newsletter-error');
    await panel.getByRole('button', {name: t.retry}).waitFor();
    await panel.getByRole('alert').filter({hasText: t.failed}).waitFor();
    await error.getByRole('button', {name: en.Toast.dismiss}).click();
    await error.waitFor({state: 'hidden'});
  } finally {await page.unroute(url);}
  await panel.getByRole('button', {name: t.retry}).click();
  await subscribe.waitFor();
  assert.equal(await panel.getByRole('alert').count(), 0);
}
