import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {Locator, Page} from 'playwright-core';
import {informationPages} from '../../src/lib/information-pages';
import {contactEmail} from '../../src/lib/store-contact';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';

// Inspect the faces used to paint the fixture text, including individual fallback glyphs.
export async function checkPageFonts(page: Page) {
  await checkTypography(page);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const {root} = await session.send('DOM.getDocument', {depth: -1});
    const elements: typeof root[] = [];
    function collect(node: typeof root) {
      if (['HEAD', 'SCRIPT', 'STYLE', 'NOSCRIPT'].includes(node.nodeName)) return;
      if (node.children?.some(child => child.nodeType === 3 && child.nodeValue.trim()) ||
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(node.nodeName)) elements.push(node);
      node.children?.forEach(collect);
    }
    collect(root);
    let painted = 0;
    for (let start = 0; start < elements.length; start += 40) {
      await Promise.all(elements.slice(start, start + 40).map(async ({nodeId, nodeName}) => {
        const {fonts} = await session.send('CSS.getPlatformFontsForNode', {nodeId});
        for (const font of fonts) {
          if (!font.glyphCount) continue;
          assert.ok(font.isCustomFont && font.familyName === 'Open Sans', nodeName + ' used ' + font.familyName);
          painted += font.glyphCount;
        }
      }));
    }
    assert.ok(painted > 0, 'Expected painted storefront text.');
  } finally {await session.detach();}
}

export async function checkInformationFonts(page: Page, artifacts: string) {
  const license = await page.request.get('/licenses/open-sans.txt');
  assert.equal(license.status(), 200);
  assert.equal(await license.text(), await readFile('src/app/fonts/OFL.txt', 'utf8'));
  for (const prefix of ['/uk', '']) {
    for (const slug of ['demo', ...Object.keys(informationPages)]) {
      const response = await page.goto(prefix + '/' + slug);
      assert.equal(response?.status(), 200);
      await page.locator('main h1').waitFor();
      // A static information page replaces its session placeholder after hydration.
      const copy = prefix ? uk : en;
      await page.locator('header').getByRole('button', {name: copy.Auth.signin, exact: true}).waitFor();
      if (slug === 'privacy-policy') {
        assert.equal(await page.locator('main li:has(h2#choices) p').textContent(), copy.Information.choicesGuidance);
        const contact = page.locator('main li:has(h2#contact)');
        const link = contact.getByRole('link');
        assert.equal(await link.count(), 1);
        assert.equal(await link.getAttribute('href'), 'mailto:' + contactEmail);
        assert.equal(await link.textContent(), contactEmail);
        assert.equal(await contact.locator('p').textContent(), copy.Information.contactGuidance);
        assert.equal(await page.locator('footer a[href^="mailto:"]').getAttribute('href'), 'mailto:' + contactEmail);
        const size = page.viewportSize()!;
        for (const theme of ['dark', 'light']) {
          const toggle = page.getByRole('button', {name: theme === 'dark' ? copy.Home.switchToDark : copy.Home.switchToLight});
          if (await toggle.isVisible()) await toggle.click();
          await page.locator('html.' + theme).waitFor();
          for (const width of [320, 768, 1440]) {
            await page.setViewportSize({width, height: 900});
            await checkTypography(page);
            assert.ok(await contact.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth));
            await contact.locator('h2').focus();
            await page.keyboard.press('Tab');
            await link.and(page.locator(':focus')).waitFor();
            if (width !== 768) await contact.screenshot({path: join(artifacts,
              ['privacy', prefix ? 'uk' : 'en', theme, width].join('-') + '.png')});
          }
        }
        await page.setViewportSize(size);
      }
      await checkPageFonts(page);
    }
  }
}

// Computed styles report the requested stack even when Chrome actually paints a fallback glyph.
export async function checkCardFonts(page: Page, selector: string) {
  const card = page.locator(selector).first();
  await card.scrollIntoViewIfNeeded();
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const {root} = await session.send('DOM.getDocument');
    for (const part of ['.card-title span', '.card-price', '.card-reviews a']) {
      const {nodeId} = await session.send('DOM.querySelector', {nodeId: root.nodeId, selector: selector + ' ' + part});
      const {fonts} = await session.send('CSS.getPlatformFontsForNode', {nodeId});
      assert.ok(fonts.length && fonts.every(font => font.isCustomFont && font.familyName === 'Open Sans'),
        selector + ' ' + part + ' used ' + fonts.map(font => font.familyName).join(', '));
    }
  } finally { await session.detach(); }
}

export async function checkFieldFocus(field: Locator) {
  await field.click();
  const state = await field.evaluate(node => {
    const style = getComputedStyle(node);
    return {dark: document.documentElement.classList.contains('dark'), focused: node.matches(':focus'),
      border: style.borderBottom, shadow: style.boxShadow, outline: style.outlineStyle};
  });
  assert.ok(state.focused);
  assert.equal(state.border, state.dark ? '1px solid rgb(234, 179, 8)' : '1px solid rgb(9, 9, 11)');
  assert.equal(state.shadow, 'none');
  assert.equal(state.outline, 'none');
}

export async function checkTypography(page: Page) {
  const result = await page.evaluate(async () => {
    await document.fonts.ready;
    const loaded = [...document.fonts].some(font =>
      font.family.replaceAll('"', '') === 'Open Sans' && font.status === 'loaded');
    const problems = new Set<string>();
    const minimum = innerWidth < 1200 ? 15 : 12;
    for (const title of document.querySelectorAll('h1, .rail-heading h2, .store-dialog > div:first-child h2, .store-dialog .store-heading')) {
      if (!title.getClientRects().length) continue;
      const marker = getComputedStyle(title, '::before');
      if (title.closest('.catalog-path')) {
        if (marker.content !== 'none' || getComputedStyle(title).paddingInlineStart !== '0px') {
          problems.add('Unexpected breadcrumb heading accent or inset');
        }
        continue;
      }
      if (title.classList.contains('sr-only')) {
        if (marker.content !== 'none') problems.add('Decorated screen-reader heading');
        continue;
      }
      if (title.matches('h1')) {
        const style = getComputedStyle(title);
        if (title.querySelector('svg, img') || title.previousElementSibling?.matches('svg') ||
            style.borderBottomWidth !== '0px' || style.textDecorationLine.includes('underline')) {
          problems.add('Unexpected icon or underline on a page heading');
        }
      }
      if (marker.content === 'none' || marker.backgroundColor === 'rgba(0, 0, 0, 0)' ||
          Math.abs(parseFloat(marker.height) - parseFloat(getComputedStyle(title).fontSize)) > .1) {
        problems.add('Missing or incorrectly sized heading accent');
      }
    }
    const actionIcons = new Map<string, string>();
    const actions = '.store-button:not(.store-icon), .home-promo-copy a, .suggestion-action, .cart-promo-help button, .checkout-applied button';
    for (const action of document.querySelectorAll<HTMLElement>(actions)) {
      if (!action.getClientRects().length || action.getAttribute('aria-busy') === 'true') continue;
      const label = action.innerText.trim();
      if (!label) continue;
      const icons = [...action.querySelectorAll('svg')].filter(icon => icon.getClientRects().length);
      if (icons.length !== 1 || icons[0].getAttribute('aria-hidden') !== 'true') {
        problems.add('Expected one decorative action icon on ' + action.className);
        continue;
      }
      if (actionIcons.has(label) && actionIcons.get(label) !== icons[0].innerHTML) problems.add('Different icons for the same action');
      actionIcons.set(label, icons[0].innerHTML);
      if (action.scrollWidth > action.clientWidth + 1 || getComputedStyle(action).whiteSpace !== 'nowrap') {
        problems.add('Action label does not fit on ' + action.className);
      }
    }
    const medium = 'input, textarea, select, .store-button, .product-tabs button, .profile-nav a, .home-promo a, .home-promo p, .card-title a span, .catalog-path a, .detail-offer > h2, .checkout-panel > summary, .auth-field label, footer a, .service-strip *';
    const semibold = 'h1, .rail-heading a, .home-promo h2, .card-price, .detail-pricing strong, .cart-unit-price strong, .checkout-total dd, .catalog-path [aria-current] > div';
    const storeLinks = 'a.text-store-link, .catalog-group-title, .catalog-descendants a, .catalog-view-all, .catalog-footer a, ' +
      '.suggestions-all .suggestion, .auth-consent a, .checkout-delivery-info a, .checkout-consents a, .checkout-summary > a, .order-id a, .order-back';
    for (const link of document.querySelectorAll(storeLinks)) {
      if (!link.getClientRects().length) continue;
      const size = getComputedStyle(link).fontSize;
      if (size !== '16px') problems.add(['Store link', link.className || link.parentElement?.className, size].join(' '));
    }
    for (const node of document.body.querySelectorAll('*')) {
      if (!(node instanceof HTMLElement) || !node.getClientRects().length) continue;
      if (!node.matches('button, input, select, textarea') &&
          ![...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && child.textContent?.trim())) continue;
      const {fontSize, fontFamily, fontWeight, fontFeatureSettings} = getComputedStyle(node);
      const expected = node.matches(semibold) ? '600' : node.matches(medium) ? '500' : null;
      const expectedFamily = '"Open Sans", "Open Sans Fallback", "Segoe UI", "Helvetica Neue", Arial, sans-serif';
      if (parseFloat(fontSize) < minimum || fontFamily !== expectedFamily || fontFeatureSettings !== '"cv11"' || (expected && fontWeight !== expected) ||
          (node.matches('.review-heading strong') ? fontWeight !== '700' : !['500', '600'].includes(fontWeight))) {
        problems.add([node.tagName, node.className, fontSize, fontFamily, fontWeight, fontFeatureSettings].join(' '));
      }
    }
    return {loaded, problems: [...problems], width: innerWidth};
  });
  assert.ok(result.loaded, 'Storefront requires the bundled Open Sans font.');
  assert.deepEqual(result.problems, [], 'Storefront typography at ' + result.width + ' px');
}
