import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {Browser, Locator, Page} from 'playwright-core';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import {enterLocalCode} from './auth-dialogs';

export type Scan = {screen: string; language: string; theme: string; width: number; rules: number; review: string[]};
type Axe = {version: string; run(root: Document, options: object): Promise<{
  passes: unknown[]; incomplete: {id: string}[]; violations: {id: string; nodes: unknown[]}[];
}>};

export async function checkRelationships(page: Page, screen: string, cycle = false) {
  const result = await page.evaluate(() => {
    const ids = [...document.querySelectorAll('[id]')].map(node => node.id);
    const attributes = ['aria-labelledby', 'aria-describedby', 'aria-activedescendant', 'aria-controls', 'for'];
    const nodes = document.querySelectorAll(attributes.map(attr => '[' + attr + ']').join(','));
    const linked = [...nodes].every(node => {
      if (!node.getClientRects().length || node.closest('[aria-hidden=true]')) return true;
      return attributes.every(attr => {
        if (attr === 'aria-controls' && node.getAttribute('aria-expanded') === 'false') return true;
        return (node.getAttribute(attr) ?? '').split(/\s+/).every(id => !id || document.getElementById(id));
      });
    });
    const dialog = document.querySelector('[role=alertdialog]') ?? document.querySelector('[role=dialog]');
    return {unique: new Set(ids).size === ids.length, linked, modal: !!dialog,
      inside: dialog?.contains(document.activeElement) && !document.activeElement?.closest('[aria-hidden=true],[inert]')};
  });
  assert.ok(result.unique && result.linked, screen + ' has duplicate IDs or unresolved references');
  if (!result.modal) return;
  assert.ok(result.inside, screen + ' opened without moving focus into the dialog');
  const start = await page.evaluateHandle(() => document.activeElement);
  try {
    const step = async (key: 'Tab' | 'Shift+Tab') => {
      await page.keyboard.press(key);
      assert.ok(await start.evaluate(node => node?.closest('[role=dialog],[role=alertdialog]')?.contains(document.activeElement)
        && !document.activeElement?.closest('[aria-hidden=true],[inert]')), screen + ' let focus escape');
    };
    await step('Shift+Tab');
    await step('Tab');
    if (!cycle) return;
    // Follow actual Tab stops through the dialog, including the boundary where focus wraps.
    for (let n = 1; n <= 90; n++) {
      await step('Tab');
      if (await start.evaluate(node => node === document.activeElement)) {
        assert.ok(n > 1, screen + ' trapped focus on one control');
        return;
      }
    }
    assert.fail(screen + ' did not return focus to the original control');
  } finally {await start.dispose();}
}

export async function inspect(page: Page, screen: string, source: string, scans: Scan[], bestPractice = false) {
  await page.evaluate(() => document.fonts.ready);
  if (source && !await page.evaluate(() => 'axe' in window)) await page.evaluate(source);
  const result = await page.evaluate(async ({label, bestPractice}) => {
    const root = document.documentElement;
    const checks = (window as Window & {axe?: Axe}).axe;
    const scan = await checks?.run(document, {
      runOnly: {type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', ...(bestPractice ? ['best-practice'] : [])]}
    });
    // Store only rule identifiers and counts. Never write DOM snapshots or form data to the report.
    return {
      screen: label, language: root.lang, theme: root.classList.contains('dark') ? 'dark' : 'light',
      width: innerWidth, overflow: root.scrollWidth - root.clientWidth,
      axe: checks?.version, rules: scan?.passes.length ?? 0, review: scan?.incomplete.map(rule => rule.id) ?? [],
      violations: scan?.violations.map(rule => [rule.id, rule.nodes.length]) ?? []
    };
  }, {label: screen, bestPractice});
  assert.ok(result.overflow <= 1, screen + ' page overflow');
  assert.deepEqual(result.violations, [], screen + ' accessibility violations ' + JSON.stringify(result.violations));
  if (source) assert.ok(result.rules > 0);
  if (['departments', 'filters', 'cart', 'sign-in', 'delete confirmation'].includes(screen)) {
    await checkRelationships(page, screen, true);
  }
  scans.push(result);
  return result;
}

// Use real tab order, including focus traps. Locator.press and locator.focus could hide broken navigation.
async function reach(page: Page, target: Locator, label: string) {
  await target.waitFor();
  for (let step = 0; step < 90; step++) {
    if (await target.evaluate(node => node === document.activeElement)) {
      const visible = await target.evaluate(async node => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const box = node.getBoundingClientRect();
        const control = box.width < 2 ? node.closest('label') ?? node : node;
        const rect = control.getBoundingClientRect();
        return node === document.activeElement && [.5, .2, .8].some(y =>
          control.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height * y)));
      });
      assert.ok(visible, label + ' focus obscured');
      return;
    }
    await page.keyboard.press('Tab');
  }
  assert.fail('Cannot reach ' + label + ' by Tab');
}

async function journey(page: Page, language: 'en' | 'uk', email: string, source: string, scans: Scan[]) {
  const copy = language === 'en' ? en : uk;
  const prefix = language === 'uk' ? '/uk' : '';
  const key = (name: string) => page.keyboard.press(name);
  const scan = async (name: string) => {
    const initial = await page.locator('html').evaluate(el => el.classList.contains('dark') ? 'dark' : 'light');
    await inspect(page, name, source, scans);
    const alternate = initial === 'dark' ? 'light' : 'dark';
    await page.emulateMedia({colorScheme: alternate});
    await page.locator('html.' + alternate).waitFor();
    await inspect(page, name, source, scans);
    await page.emulateMedia({colorScheme: initial});
    await page.locator('html.' + initial).waitFor();
  };
  const activate = async (control: Locator, name: string, press = 'Enter') => {
    await reach(page, control, name);
    await key(press);
  };
  const dialog = page.getByRole('dialog');
  const button = (name: string) => page.getByRole('button', {name, exact: true}).filter({visible: true}).first();
  const main = page.locator('main');
  const field = (name: string) => main.locator('[name="' + name + '"]');
  const focus = (control: Locator) => control.and(page.locator(':focus')).waitFor();
  await page.goto(prefix || '/');
  const search = page.locator('header [name=q]:visible');
  await reach(page, search, 'search');
  await page.keyboard.type('Arco');
  await page.locator('[role=listbox] [role=option]').first().waitFor();
  await key('ArrowDown');
  assert.ok(await search.evaluate(node => document.getElementById(node.getAttribute('aria-activedescendant') ?? '')?.role === 'option'));
  await scan('suggestions');
  await key('Escape');
  await focus(search);
  await key('Enter');
  await page.waitForURL(url => url.pathname === prefix + '/catalog' && url.searchParams.get('q') === 'Arco');
  const compact = page.viewportSize()!.width < 960;
  if (compact) await activate(button(copy.Listing.filters), 'filter drawer');
  // Scan the category targets while they are visible, before Tab scrolls them under the sticky header.
  await reach(page, page.locator('.filter-directory:visible .filter-children summary:visible').first(), 'subcategory');
  await scan('departments');
  const availability = page.locator('input[name=inStock]:checked:visible');
  await reach(page, availability, 'availability');
  await key('ArrowDown');
  await page.waitForURL(url => url.searchParams.get('inStock') === '1');
  await focus(availability);
  if (!compact) {
    // Check native keyboard scrolling first, then center the active group for both axe scans.
    assert.ok(await availability.evaluate(node => {
      const rect = node.closest('label')!.getBoundingClientRect();
      return rect.top >= document.querySelector('#store-header')!.getBoundingClientRect().bottom && rect.bottom <= innerHeight;
    }), 'Selected availability label is clipped');
    await availability.evaluate(node => node.scrollIntoView({block: 'center', behavior: 'instant'}));
  }
  await scan('filters');
  if (compact) await key('Escape');
  await activate(page.locator('[data-product="arco-studio"] h3 a:visible'), 'product');
  await reach(page, page.locator('[name=product-sku]:checked:visible'), 'variant');
  await key('ArrowRight');
  await page.waitForURL(url => url.searchParams.get('sku') === 'FB-ARS-SLV');
  await scan('variant');
  await activate(page.locator('.detail-purchase:visible').first(), 'add to cart');
  await page.locator('.detail-purchase[aria-pressed=true]:visible').first().waitFor();
  await activate(page.locator('header .header-cart'), 'cart');
  await dialog.locator('[data-cart-line]').filter({hasText: 'FB-ARS-SLV'}).waitFor();
  const toast = page.locator('.store-toast[data-kind=success]');
  await toast.waitFor({state: 'attached'});
  assert.ok(await toast.isHidden());
  const close = dialog.getByRole('button').first();
  await reach(page, close, 'cart close');
  if (compact) {
    // The notice must keep its remaining visible time while the modal hides the background.
    await page.waitForTimeout(5100);
    await key('Escape');
    await toast.waitFor();
    await activate(page.locator('header .header-cart'), 'reopen cart');
    await dialog.waitFor();
    await toast.waitFor({state: 'hidden'});
  }
  await scan('cart');
  await activate(dialog.getByRole('link', {name: copy.Cart.checkout, exact: true}), 'checkout');
  await activate(page.locator('.checkout-login'), 'checkout sign-in');
  await activate(button(copy.Auth.emailCode), 'email sign-in');
  await reach(page, dialog.locator('input[type=email]'), 'email');
  await page.keyboard.type(email);
  await activate(dialog.locator('[name=consent]'), 'account consent', 'Space');
  await scan('sign-in');
  await activate(button(copy.Auth.sendCode), 'send code');
  await focus(dialog.locator('[name=code]'));
  await enterLocalCode(dialog, 'sign-in', email, email, true);
  await activate(button(copy.Auth.verifyCode), 'verify');
  await dialog.waitFor({state: 'hidden'});
  await main.locator('.checkout-lines').getByText('FB-ARS-SLV', {exact: false}).waitFor();
  await focus(main.locator('h1'));
  assert.equal(await main.locator('h1').evaluate(el => getComputedStyle(el).outlineStyle), 'none');
  await field('given').and(page.locator(':enabled')).waitFor();
  await key('Tab');
  await focus(main.locator('.checkout-sections summary').first());
  await key('Tab');
  await focus(main.locator('#demo-data-checkout a'));
  await main.getByText(copy.DemoData.checkout, {exact: true}).waitFor();
  assert.equal(await field('email').inputValue(), email);
  const submit = page.locator('.checkout-summary > button[type=submit]');
  assert.ok(await submit.isDisabled());
  await scan('checkout');
  for (const [name, value] of Object.entries({given: 'Demo', family: 'Shopper', phone: '1', city: 'Kyiv', addressLine1: 'Example 4'})) {
    await reach(page, field(name), name);
    await page.keyboard.type(value);
  }
  await activate(field('saveDetails'), 'save invalid details');
  const phone = field('phone');
  await focus(phone);
  await reach(page, phone, 'invalid phone');
  assert.equal(await phone.getAttribute('aria-invalid'), 'true');
  assert.equal(await phone.getAttribute('aria-describedby'), 'checkout-field-error');
  assert.equal(await main.locator('#checkout-field-error').innerText(), copy.Checkout.phoneInvalid);
  await scan('validation');
  assert.ok(await main.locator('#checkout-field-error').evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const arrow = document.querySelector('.back-to-top:enabled')?.getBoundingClientRect();
    return !arrow || [...range.getClientRects()].every(box =>
      box.right <= arrow.left || box.bottom <= arrow.top || box.top >= arrow.bottom);
  }), 'Floating control must leave the error text readable');
  await key('ControlOrMeta+a');
  await page.keyboard.type('+14155550155');
  assert.equal(await phone.getAttribute('aria-invalid'), null);
  await activate(field('saveDetails'), 'save corrections');
  const saved = main.locator('#checkout-save-status[role=status]');
  await focus(saved);
  await reach(page, saved, 'saved status');
  assert.equal(await saved.innerText(), copy.Profile.saved);
  assert.ok(await submit.isDisabled());
  await activate(field('terms'), 'terms', 'Space');
  assert.ok(await submit.isDisabled());
  await activate(field('privacy'), 'privacy', 'Space');
  const total = await main.locator('[data-checkout-total]').innerText();
  assert.ok(await submit.isEnabled());
  await scan('agreements');
  const original = page.viewportSize()!;
  for (const width of [320, 640, 768, 959, 960, 1280]) {
    await page.setViewportSize({width, height: width === 320 ? 568 : 800});
    await inspect(page, 'checkout reflow', source, scans);
    assert.ok(await submit.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  }
  await page.locator('html').evaluate(node => {node.style.fontSize = '200%';});
  for (const width of [960, 1280]) {
    await page.setViewportSize({width, height: 800});
    await inspect(page, 'enlarged checkout text', source, scans);
    assert.ok(await search.evaluate(node => node.getBoundingClientRect().width >= 120), 'Search remains usable with enlarged text');
    assert.ok(await submit.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  }
  await page.locator('html').evaluate(node => node.style.removeProperty('font-size'));
  await page.setViewportSize(original);

  // Commit once and interrupt only the first response, then retry using the focused control.
  let committed = '';
  let attempts = 0;
  await page.route('**/api/checkout', async route => {
    attempts++;
    if (attempts > 1) return route.continue();
    const result = await route.fetch();
    if (result.status() === 201) committed = (await result.json()).orderId;
    await route.abort('failed');
  });
  await activate(submit, 'purchase');
  await focus(submit.filter({hasText: copy.Checkout.retry}));
  await reach(page, submit, 'retry');
  assert.equal(await submit.getAttribute('aria-describedby'), 'checkout-status');
  assert.equal(await main.locator('#checkout-status[role=status]').innerText(), copy.Checkout.recover);
  assert.ok(committed && attempts === 1);
  await scan('recovery');
  await key('Enter');
  await main.locator('[data-order-id]').waitFor();
  assert.equal(await main.locator('[data-order-id]').innerText(), committed);
  assert.equal(attempts, 2);
  assert.equal(await main.locator('.receipt .checkout-total dd').innerText(), total);
  await scan('receipt');
  await activate(main.locator('.receipt a[href*="/cabinet/orders/"]'), 'order history');
  await main.locator('[data-order]').waitFor();
  const summary = await main.locator('[data-order] > summary').ariaSnapshot();
  assert.ok(summary.includes(copy.Orders.itemCount) && summary.includes(copy.Checkout.orderNumber) && summary.includes(committed));
  await scan('order');
  await activate(button(copy.Store.menu), 'account menu');
  const remove = dialog.getByRole('button', {name: copy.Sidebar.deleteAccount, exact: true});
  await activate(remove, 'delete account');
  const prompt = page.getByRole('alertdialog');
  await prompt.waitFor();
  await scan('delete confirmation');
  await key('Escape');
  await prompt.waitFor({state: 'hidden'});
  await focus(remove);
  await activate(remove, 'reopen confirmation');
  const deleted = page.waitForResponse(response => response.url().endsWith('/api/auth/delete-store-account'));
  await activate(prompt.getByRole('button', {name: copy.Sidebar.deleteAccount, exact: true}), 'confirm deletion');
  assert.equal((await deleted).status(), 200);
  await page.locator('header').getByRole('button', {name: copy.Auth.signin, exact: true}).waitFor();
}

export async function runAccessible(browser: Browser, origin: string, nonce: string, artifacts: string) {
  assert.equal(origin, 'http://localhost:3146');
  const source = process.env.E2E_AXE_PATH ? await readFile(process.env.E2E_AXE_PATH, 'utf8') : '';
  const scans: Scan[] = [];
  for (const [language, colorScheme, width] of [['en', 'light', 1280], ['uk', 'dark', 320]] as const) {
    const page = await browser.newPage({baseURL: origin, colorScheme, reducedMotion: 'reduce',
      viewport: {width, height: width === 320 ? 568 : 900}});
    page.setDefaultTimeout(12000);
    try {
      // No external transport, including browser diagnostics, during simulated checkout and recovery.
      let external = 0;
      await page.context().route(url => /^https?:$/.test(url.protocol) && url.origin !== origin, route => {
        external++;
        return route.abort();
      });
      await journey(page, language, language + '-' + nonce + '@example.test', source, scans);
      assert.equal(external, 0, 'Unexpected external request during the local keyboard journey');
      console.log('PASSED keyboard journey', language, colorScheme, width);
    } finally {await page.close();}
  }
  await writeFile(join(artifacts, 'accessibility.json'), JSON.stringify({browser: browser.version(), scans}, null, 2) + '\n');
  console.log('PASSED accessibility checkpoints', scans.length, source ? 'with axe' : 'without axe');
}
