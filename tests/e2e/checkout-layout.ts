import assert from 'node:assert/strict';
import {join} from 'node:path';
import type {ConsoleMessage, Page} from 'playwright-core';
import {countries} from '../../src/lib/countries';
import {checkMiddleName} from './storefront-controls';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import {attributes as enAttributes} from '../../prisma/fixtures/demo/catalog.en.json';
import {attributes as ukAttributes} from '../../prisma/fixtures/demo/catalog.uk.json';
import {checkFieldFocus, checkPageFonts, checkTypography} from './typography';

export async function compareCheckout(page: Page, artifacts: string, guest: boolean) {
  const problems: string[] = [];
  function inspect(text: string) {
    if (/hydrat|react.dev\/errors\/418/i.test(text)) problems.push('hydration');
    if (/encountered a script tag/i.test(text)) problems.push('script tag');
  }
  const onError = (error: Error) => inspect(error.message);
  const onConsole = (message: ConsoleMessage) => inspect(message.text());
  page.on('pageerror', onError);
  page.on('console', onConsole);
  const root = page.locator('.checkout-page:visible');
  const shopper = guest ? 'guest' : 'account';
  for (const [locale, path] of [['uk', '/uk/checkout'], ['en', '/checkout']] as const) {
    const response = await page.goto(path);
    const copy = locale === 'uk' ? uk : en;
    const variant = (locale === 'uk' ? ukAttributes : enAttributes).finish.values.silver;
    await root.locator('.checkout-lines').getByText(variant + ' · ' + copy.Checkout.sku.replace('{sku}', 'FB-ARS-SLV'), {exact: true}).waitFor();
    if (guest) assert.equal(await root.locator('[name=middle]').count(), 0);
    else {
      await root.locator('#checkout-code').waitFor();
      const notice = root.locator('#demo-data-checkout');
      await notice.getByText(copy.DemoData.checkout, {exact: true}).waitFor();
      assert.ok((await notice.innerText()).includes(copy.DemoData.draft));
      const policy = notice.getByRole('link', {name: copy.DemoData.policy});
      assert.equal(await policy.getAttribute('href'), (locale === 'uk' ? '/uk' : '') + '/privacy-policy');
      assert.equal(await policy.getAttribute('target'), '_blank');
      await root.locator('summary').first().focus();
      await page.keyboard.press('Tab');
      await policy.and(page.locator(':focus')).waitFor();
      await page.keyboard.press('Tab');
      await root.locator('input[name=given]:focus').waitFor();
      const html = await response!.text();
      const rendered = await root.locator('select[name=countryCode] option').evaluateAll(options =>
        options.map(el => [el.getAttribute('value'), el.textContent]));
      const server = await page.evaluate(markup => {
        const doc = new DOMParser().parseFromString(markup, 'text/html');
        return Array.from(doc.querySelectorAll('select[name=countryCode] option'), el => [el.getAttribute('value'), el.textContent]);
      }, html);
      assert.deepEqual(rendered, server);
      assert.deepEqual(rendered.map(([code]) => code).sort(), countries);
      assert.equal(rendered.find(([code]) => code === 'HK')?.[1], new Intl.DisplayNames(locale, {type: 'region'}).of('HK'));
      assert.ok(await root.locator('.checkout-summary button[type=submit]').isDisabled());
      await checkMiddleName(root, (locale === 'uk' ? uk : en).Checkout.middle);
    }
    const carriers = root.locator('.checkout-carriers');
    assert.deepEqual(await carriers.locator('label').allInnerTexts(), Object.values(copy.Carriers));
    if (guest) {
      const radios = carriers.getByRole('radio');
      assert.ok(await radios.first().isChecked());
      await radios.first().press('ArrowRight');
      await root.locator('.checkout-summary dt').filter({hasText: copy.Carriers.ukrposhta}).waitFor();
      await carriers.getByText(copy.Carriers.meest).click();
      assert.ok(await radios.last().isChecked());
      await radios.first().check();
    }
    await checkPageFonts(page);
    for (const theme of ['dark', 'light']) {
      await page.evaluate(mode => {
        localStorage.setItem('theme', mode);
        window.dispatchEvent(new StorageEvent('storage', {key: 'theme', newValue: mode}));
      }, theme);
      await page.locator('html.' + theme).waitFor();
      if (!guest) await checkFieldFocus(root.locator('#checkout-code'));
      await page.evaluate(() => document.fonts.ready);
      for (const width of [320, 368, 375, 390, 535, 536, 639, 640, 875, 959, 960, 961, 1199, 1200, 1440, 1535, 1536]) {
        await page.setViewportSize({width, height: 1000});
        if (width === 320 || width === 1440) await checkTypography(page);
        const fit = await root.evaluate(panel => {
          const aside = panel.querySelector('aside')!.getBoundingClientRect();
          const fields = panel.querySelector('.checkout-sections')!.getBoundingClientRect();
          return [...panel.querySelectorAll<HTMLElement>('.checkout-carriers span')].every(el =>
            el.scrollWidth <= el.clientWidth + 1 && el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1) &&
            document.documentElement.scrollWidth <= innerWidth &&
            (innerWidth >= 960 ? aside.width === 360 && aside.left >= fields.right : aside.top >= fields.bottom) &&
            [...panel.querySelectorAll('button, input, select, summary')].filter(el => el.getClientRects().length).every(el =>
              el.getBoundingClientRect().left >= -1 && el.getBoundingClientRect().right <= innerWidth + 1 &&
              (!el.matches('button') || el.scrollWidth <= el.clientWidth + 1));
        });
        assert.ok(fit, [shopper, locale, theme, width].join(' '));
        if ((locale === 'uk' && width === 390) || (locale === 'en' && width === 1440)) {
          await page.evaluate(() => window.scrollTo(0, 0));
          await root.screenshot({path: join(artifacts, 'checkout-' + shopper + '-' + theme + '-' + width + '.png'),
            animations: 'disabled', maskColor: '#9296a3', mask: [root.locator('[name=email]')]});
        }
      }
    }
  }
  await page.setViewportSize({width: 1440, height: 900});
  if (!guest) await root.locator('[name=given]').fill('');
  const summary = root.locator('summary').first();
  await summary.press('Enter');
  await root.locator('.checkout-panel-body').first().waitFor({state: 'hidden'});
  if (guest) await summary.press('Enter');
  else {
    await summary.press('Enter');
    await root.locator('[name=saveDetails]').click();
    await root.locator('[name=given]:focus').waitFor();
  }
  await root.locator('.checkout-panel-body').first().waitFor();
  page.off('pageerror', onError);
  page.off('console', onConsole);
  assert.deepEqual(problems, []);
}
