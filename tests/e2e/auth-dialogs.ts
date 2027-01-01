import assert from 'node:assert/strict';
import {checkSubscription} from './toasts';
import {checkFieldFocus, checkTypography} from './typography';
import {createHash, randomBytes, randomInt} from 'node:crypto';
import {readFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import type {Locator, Page} from 'playwright-core';
import {resendDelaySeconds} from '../../src/lib/auth';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';

const widths = [320, 360, 375, 376, 383, 384, 390, 463, 464, 465, 527, 528, 529, 639, 640, 641, 768, 1440];
const examplePhone = '+12025550123';

async function checkFullCode(code: Locator) {
  const visible = await code.evaluate(node => {
    const field = node as HTMLInputElement;
    const slots = field.parentElement!;
    const style = getComputedStyle(field);
    const inset = parseFloat(style.textIndent);
    // The first and last digits must stay centered over the six underlines.
    const canvas = document.createElement('canvas').getContext('2d')!;
    canvas.font = [style.fontWeight, style.fontSize, style.fontFamily].join(' ');
    const digit = canvas.measureText('0').width;
    const step = digit + parseFloat(style.letterSpacing);
    const slot = slots.getBoundingClientRect().width / 6;
    const first = field.getBoundingClientRect().left - slots.getBoundingClientRect().left - field.scrollLeft + inset + digit / 2;
    return field.value.length === 6 && Math.abs(first - slot / 2) < 1 && Math.abs(first + step * 5 - slot * 5.5) < 1;
  });
  assert.ok(visible, 'All six digits must align with their slots, including after focus and paste');
}

export async function enterLocalCode(dialog: Locator, purpose: string, to: string, inboxKey = to, keyboard = false) {
  const code = dialog.locator('[name=code]');
  const hash = createHash('sha256').update(purpose + ':' + inboxKey).digest('hex');
  const inbox = join('.local', 'auth-inbox', purpose + '-' + hash + '.json');
  try {
    await code.waitFor();
    const receipt = JSON.parse(await readFile(inbox, 'utf8'));
    assert.equal(receipt.to, to);
    assert.ok(!(await code.inputValue()), 'The production build must not return a code');
    assert.ok(!(await dialog.innerText()).includes(receipt.code), 'Test codes stay private');
    if (keyboard) await dialog.page().keyboard.type(receipt.code);
    else await code.fill(receipt.code);
    await checkFullCode(code);
  } finally {await rm(inbox, {force: true});}
}

async function checkLayout(page: Page, dialog: Locator, label: string) {
  for (const width of widths) {
    await page.setViewportSize({width, height: width <= 390 ? 568 : 1024});
    if (width === 320 || width === 1440) await checkTypography(page);
    const measured = await dialog.evaluate(root => {
      const rect = root.getBoundingClientRect();
      const body = root.querySelector('.auth-body')!;
      const content = root.querySelector('.auth-content')!;
      const account = root.querySelector('.auth-account-action');
      const accountGap = account && account.querySelector('button')!.getBoundingClientRect().top -
        account.previousElementSibling!.getBoundingClientRect().bottom;
      const overflow = [...root.querySelectorAll('button, .auth-consent, .auth-fields, .auth-body, .auth-code')].filter(item =>
        (item.matches('button') && getComputedStyle(item).whiteSpace !== 'nowrap') ||
        (!item.matches('.auth-code') && item.scrollWidth > item.clientWidth + 1) || item.getBoundingClientRect().right > rect.right ||
        item.getBoundingClientRect().left < rect.left);
      return {width: rect.width, height: rect.height, form: content.clientWidth, accountGap,
        centered: Math.abs(rect.left * 2 + rect.width - document.documentElement.clientWidth) < 1,
        scrollable: body.scrollHeight <= body.clientHeight || getComputedStyle(body).overflowY === 'auto',
        overflow: overflow.map(item => item.className)};
    });
    assert.equal(measured.width, Math.min(width - 16, 512), label + ' ' + width);
    assert.equal(measured.accountGap, 48, label + ' account action at ' + width);
    assert.ok(Math.abs(measured.form - Math.min(400, measured.width - 2 * Math.min(24, width * .05))) <= 1, label + ' ' + width);
    assert.ok(measured.centered && measured.scrollable && measured.height <= page.viewportSize()!.height - 16);
    assert.deepEqual(measured.overflow, [], label + ' ' + width);
  }
}

export async function compareDialogs(page: Page, artifacts: string) {
  const dialog = page.locator('.auth-dialog');
  const action = (name: string) => dialog.getByRole('button', {name, exact: true});
  for (const [locale, copy] of [['uk', uk], ['en', en]] as const) {
    const t = copy.Auth;
    await page.goto(locale === 'uk' ? '/uk' : '/');
    const trigger = page.locator('header').getByRole('button', {name: t.signin, exact: true});
    await trigger.waitFor();
    assert.equal(await page.locator('.newsletter-panel').count(), 0);
    for (const theme of ['light', 'dark']) {
      const toggle = page.getByRole('button', {name: theme === 'dark' ? copy.Home.switchToDark : copy.Home.switchToLight});
      if (await toggle.isVisible()) await toggle.click();
      await page.locator('html.' + theme).waitFor();
      async function check(screen: string) {
        await checkLayout(page, dialog, [locale, theme, screen].join(' '));
        if (locale === 'uk') {
          if (screen === 'recover-confirm') await page.setViewportSize({width: 1440, height: 1280});
          await dialog.locator('.auth-body').evaluate(body => {body.scrollTop = 0;});
          await page.mouse.move(1, 1);
          await dialog.screenshot({path: join(artifacts, 'auth-' + screen + '-' + theme + '.png'), animations: 'disabled'});
        }
      }
      await trigger.press('Enter');
      await dialog.locator('input[name=email]:focus').waitFor();
      await checkFieldFocus(dialog.locator('input[name=email]'));
      await check('signin');
      assert.equal(await action(t.emailCode).locator('svg[aria-hidden=true]').count(), 1);
      assert.ok(await action(t.emailCode).evaluate(button => getComputedStyle(button).borderStyle === 'solid' &&
        button.clientWidth === button.previousElementSibling?.clientWidth));
      await page.mouse.click(2, 2);
      assert.ok(await dialog.isVisible());
      await action(t.showPassword).click();
      assert.equal(await dialog.locator('[name=password]').getAttribute('type'), 'text');
      await action(t.hidePassword).click();
      await action(t.forgotPassword).click();
      await action(t.remember).waitFor();
      await check('recover');
      await action(t.remember).click();
      await action(t.register).click();
      const consent = dialog.locator('[name=consent]');
      await consent.waitFor();
      assert.ok(await action(t.continue).isDisabled());
      assert.equal(await dialog.locator('.auth-consent a').getAttribute('href'), (locale === 'uk' ? '/uk' : '') + '/terms#account');
      if (theme === 'light') await consent.check();
      assert.equal(await action(t.continue).isEnabled(), theme === 'light');
      await check('register');
      await action(t.phone).click();
      await dialog.locator('[name=phone]').waitFor();
      assert.ok(!await consent.isChecked());
      await check('phone-register');
      await action(t.back).click();
      await action(t.emailCode).click();
      await consent.waitFor();
      await check('email-code');
      await page.route('**/api/auth/email-otp/send-verification-otp',
        route => route.fulfill({json: {success: true, devOtp: '012345'}}), {times: 1});
      await dialog.locator('[name=email]').fill('customer@example.test');
      await consent.check();
      await action(t.sendCode).click();
      const emailCode = dialog.locator('[name=code]:focus');
      await emailCode.waitFor();
      await dialog.getByText(t.demoEmail, {exact: true}).waitFor();
      assert.equal(await emailCode.inputValue(), '012345');
      await checkFullCode(emailCode);
      await action(t.changeDetails).click();
      await action(t.back).click();
      await action(t.close).click();
      await page.reload();
      await trigger.click();
      await action(t.phone).click();
      await dialog.locator('[name=phone]').waitFor();
      await check('phone');
      // Use a synthetic example only. Real production responses are checked separately.
      await page.route('**/api/auth/phone-number/send-otp', route => route.fulfill({json: {message: 'ok', devOtp: '012345'}}), {times: 1});
      await dialog.locator('[name=phone]').fill(examplePhone);
      await consent.check();
      await action(t.sendCode).click();
      const code = dialog.locator('[name=code]');
      await code.and(page.locator(':focus')).waitFor();
      assert.equal(await code.inputValue(), '012345');
      await code.press('End');
      await check('phone-confirm');
      await checkFullCode(code);
      await code.fill('1 2-3 4');
      assert.equal(await code.inputValue(), '1234');
      await code.evaluate(el => {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', '012-345');
        el.dispatchEvent(new ClipboardEvent('paste', {clipboardData, bubbles: true, cancelable: true}));
      });
      assert.equal(await code.inputValue(), '012345');
      await page.setViewportSize({width: 320, height: 568});
      await code.press('Home');
      await checkFullCode(code);
      await code.press('End');
      await code.press('Backspace');
      await code.press('6');
      assert.equal(await code.inputValue(), '012346');
      await checkFullCode(code);
      await action(t.shortEmail).click();
      await dialog.locator('[name=email]:focus').waitFor();
      assert.equal(await dialog.locator('[name=password]').inputValue(), '');
      await page.keyboard.press('Escape');
      await trigger.and(page.locator(':focus')).waitFor();
      await page.setViewportSize({width: 1440, height: 900});
      await page.reload();
      await trigger.waitFor();
      await trigger.click();
      await action(t.forgotPassword).click();
      await page.route('**/api/auth/email-otp/request-password-reset', route => route.fulfill({json: {success: true}}), {times: 1});
      await dialog.locator('[name=email]').fill('customer@example.test');
      await action(t.sendCode).click();
      await dialog.locator('[name=code]:focus').waitFor();
      await check('recover-confirm');
      assert.equal(await dialog.locator('[name=password]').getAttribute('autocomplete'), 'new-password');
      await action(t.close).click();
      await trigger.click();
      assert.equal(await dialog.locator('[name=email]').inputValue(), '');
      await page.reload();
      await trigger.waitFor();
      if (locale === 'en' && theme === 'dark') {
        const reply = Promise.withResolvers<void>();
        await page.route('**/api/auth/email-otp/request-password-reset', async route => {
          await reply.promise;
          await route.fulfill({json: {success: true, devOtp: '012345'}});
        }, {times: 1});
        await trigger.click();
        await action(t.forgotPassword).click();
        await dialog.locator('[name=email]').fill('previous@example.test');
        const requested = page.waitForRequest('**/api/auth/email-otp/request-password-reset');
        await action(t.sendCode).click();
        await requested;
        await action(t.close).click();
        await trigger.click();
        reply.resolve();
        await action(t.continue).waitFor();
        assert.equal(await dialog.locator('[name=email]').inputValue(), '');
        assert.equal(await dialog.locator('[name=code]').count(), 0);
        await action(t.close).click();
      }
    }
  }
}

async function checkHostedDialog(page: Page, artifacts: string) {
  await page.clock.install();
  // Static pages ask for the server's public auth flags after hydration. Only substitute
  // those flags on this guest page. The integration suite exercises the actual hosted handler.
  await page.route(/\/terms(?:\?|$)/, async route => {
    if (!route.request().headers()['next-action']) return route.continue();
    const response = await route.fetch();
    const body = (await response.text()).replace(/"features":\{[^{}]*"hosted":false[^{}]*\}/,
      '"features":{"google":true,"hosted":true,"localEmail":false}');
    await route.fulfill({response, body});
  });
  await page.route('**/api/auth/sign-in/social', route => route.fulfill({status: 503, json: {}}));
  await page.route('**/api/auth/demo/request-code', route => route.fulfill({json: {demoCode: '012345'}}));
  await page.route('**/api/auth/demo/confirm-code', route => route.fulfill({json: {requiresEmail: true}}));
  await page.route('**/api/auth/email-otp/send-verification-otp',
    route => route.fulfill({json: {success: true, devOtp: '012345'}}));
  const dialog = page.locator('.auth-dialog');
  for (const [prefix, copy] of [['/uk', uk], ['', en]] as const) {
    const t = copy.Auth;
    const path = prefix + '/terms';
    const google = dialog.getByRole('button', {name: t.google, exact: true});
    await page.goto(path);
    const trigger = page.locator('header').getByRole('button', {name: t.signin, exact: true});
    await trigger.waitFor();
    for (const theme of ['light', 'dark']) {
      const toggle = page.getByRole('button', {name: theme === 'dark' ? copy.Home.switchToDark : copy.Home.switchToLight});
      if (await toggle.isVisible()) await toggle.click();
      await page.locator('html.' + theme).waitFor();
      await trigger.press('Enter');
      const action = (name: string) => dialog.getByRole('button', {name, exact: true});
      await dialog.locator('[name=email]:focus').waitFor();
      assert.ok(await google.isEnabled());
      assert.equal(await dialog.locator('.auth-provider-note').count(), 0);
      assert.equal(await google.getAttribute('aria-describedby'), null);
      for (const label of [t.forgotPassword, t.register, t.phone, t.emailCode]) assert.ok(await action(label).isVisible());
      const label = (prefix ? 'uk' : 'en') + '-' + theme;
      await checkLayout(page, dialog, 'Hosted sign-in ' + label);
      await dialog.screenshot({path: join(artifacts, 'hosted-signin-' + label + '.png')});
      await page.setViewportSize({width: 320, height: 568});
      const sent = page.waitForRequest('**/api/auth/sign-in/social');
      await google.tap();
      assert.equal((await sent).postDataJSON().callbackURL, path);
      await dialog.getByRole('alert').waitFor();
      assert.ok(await google.isEnabled());
      await action(t.shortPhone).tap();
      await dialog.getByText(t.demoDetails).waitFor();
      await checkLayout(page, dialog, 'Demo phone ' + label);
      await dialog.locator('[name=phone]').fill(examplePhone);
      await dialog.locator('[name=consent]').check();
      await action(t.getDemoCode).click();
      const code = dialog.locator('[name=code]');
      await code.and(page.locator(':focus')).waitFor();
      assert.equal(await code.inputValue(), '012345');
      await dialog.getByText(t.demoCodeHint).waitFor();
      await checkLayout(page, dialog, 'Demo code ' + label);
      await dialog.screenshot({path: join(artifacts, 'hosted-code-' + label + '.png')});
      await page.setViewportSize({width: 320, height: 568});
      await checkFullCode(code);
      assert.equal(await code.isEditable(), false);
      await code.press('Backspace');
      assert.equal(await code.inputValue(), '012345');
      for (const [reason, message, replacement] of [
        ['INVALID_OTP', t.errors.invalidDemoCode, '654321'],
        ['OTP_EXPIRED', t.errors.expired, '123456']
      ]) {
        const current = await code.inputValue();
        await page.route('**/api/auth/demo/confirm-code', route =>
          route.fulfill({status: 400, json: {code: reason}}), {times: 1});
        const confirm = page.waitForRequest('**/api/auth/demo/confirm-code');
        await action(t.confirmDemoCode).tap();
        assert.equal((await confirm).postDataJSON().code, current);
        await dialog.getByText(message, {exact: true}).waitFor();
        assert.equal(await code.count(), 0);
        assert.equal(await dialog.getByText(t.demoCodeHint).count(), 0);
        await page.clock.fastForward((resendDelaySeconds + 1) * 1000);
        await page.route('**/api/auth/demo/request-code', route =>
          route.fulfill({json: {demoCode: replacement}}), {times: 1});
        await action(t.newDemoCode).tap();
        await code.waitFor();
        assert.equal(await code.inputValue(), replacement);
      }
      await action(t.confirmDemoCode).tap();
      await dialog.getByRole('heading', {name: t.demoMailboxTitle}).waitFor();
      const mailbox = dialog.getByRole('textbox', {name: t.mailboxCode, exact: true});
      assert.equal(await mailbox.inputValue(), '');
      assert.ok(await mailbox.isEditable());
      await page.keyboard.press('Escape');
      await dialog.waitFor({state: 'hidden'});
      await page.setViewportSize({width: 1440, height: 900});
      await page.reload();
      await trigger.click();
      await action(t.emailCode).click();
      await dialog.locator('[name=email]').fill('customer@example.test');
      await dialog.locator('[name=consent]').check();
      await action(t.sendCode).click();
      await code.and(page.locator(':focus')).waitFor();
      assert.equal(await code.inputValue(), '', 'Hosted email requires the code from the mailbox');
      assert.equal(await dialog.getByText(t.demoEmail).count(), 0);
      await page.keyboard.press('Escape');
      await dialog.waitFor({state: 'hidden'});
      await page.setViewportSize({width: 1440, height: 900});
      // Start each theme with fresh form state, independent of the prior mailbox resend timer.
      await page.reload();
    }
    await page.goto(path + '?authError=1&error=access_denied#account');
    await dialog.getByText(t.errors.googleCancelled).waitFor();
    assert.equal(new URL(page.url()).search, '');
    assert.equal(new URL(page.url()).hash, '#account');
    await dialog.getByRole('button', {name: t.close}).click();
  }
}

export async function checkAuthDialogs(page: Page, email: string, artifacts: string) {
  const hosted = await page.context().newPage();
  hosted.setDefaultTimeout(15000);
  try {await checkHostedDialog(hosted, artifacts);} finally {await hosted.close();}
  await page.goto('/catalog?sort=newest#main');
  const original = page.url();
  const t = en.Auth;
  const dialog = page.locator('.auth-dialog');
  const action = (name: string) => dialog.getByRole('button', {name, exact: true});
  const header = (name: string) => page.locator('header').getByRole('button', {name, exact: true});
  const password = randomBytes(16).toString('hex');
  const replacement = randomBytes(16).toString('hex');
  const input = (name: string) => dialog.locator('[name=' + name + ']');
  await header(en.Store.menu).click();
  await page.locator('.store-sidebar').getByRole('button', {name: t.signin, exact: true}).click();
  await input('email').waitFor();
  await action(t.close).click();
  await dialog.waitFor({state: 'hidden'});
  await page.keyboard.press('Escape');
  await header(t.signin).click();
  await action(t.register).click();
  await input('name').fill('Demo shopper');
  await input('email').fill(email);
  await input('password').fill(password);
  await input('confirmation').fill(replacement);
  assert.ok(await input('name').evaluate(field => (field as HTMLInputElement).value === 'Demo shopper'),
    'Registration focus must stay in the chosen field during fast entry');
  assert.ok(await input('confirmation').evaluate(field => field.matches(':focus') && field.matches(':valid')));
  await input('consent').check();
  await action(t.continue).click();
  await dialog.getByRole('alert').filter({hasText: t.errors.mismatch}).waitFor();
  await input('confirmation').fill(password);
  await action(t.continue).click();
  await enterLocalCode(dialog, 'email-verification', email);
  assert.equal(await dialog.getByText(t.passwordHint).count(), 0);
  await action(t.verifyCode).click();
  await header(t.account).waitFor();
  await header(t.account).click();
  await action(t.signout).click();
  await header(t.signin).waitFor();
  await page.reload();
  await header(t.signin).click();
  await input('email').fill(email);
  await action(t.forgotPassword).click();
  assert.equal(await input('email').inputValue(), email);
  await action(t.sendCode).click();
  await input('code').waitFor();
  await checkLayout(page, dialog, 'password reset');
  await enterLocalCode(dialog, 'forget-password', email);
  await input('password').fill(replacement);
  await input('confirmation').fill(replacement);
  await action(t.savePassword).click();
  await dialog.getByText(t.resetDone).waitFor();
  await input('password').fill(replacement);
  await action(t.continue).click();
  await header(t.account).waitFor();
  assert.equal(page.url(), original);
  await header(t.account).click();
  await action(t.signout).click();
  await header(t.signin).waitFor();
  await page.reload();
  await page.setViewportSize({width: 320, height: 568});
  await header(t.signin).tap();
  await action(t.shortPhone).tap();
  const phone = '+1555' + randomInt(1_000_000, 10_000_000);
  await input('phone').fill(phone);
  await input('consent').check();
  await action(t.sendCode).tap();
  await enterLocalCode(dialog, 'phone-verification', phone);
  await action(t.confirmPhone).tap();
  await header(t.account).waitFor();
  assert.equal(page.url(), original);
  await checkNewsletter(page, 'newsletter-' + email, artifacts);
}

async function checkNewsletter(page: Page, email: string, artifacts: string) {
  const panel = page.locator('.newsletter-panel');
  for (const [locale, copy] of [['uk', uk], ['en', en]] as const) {
    await page.goto(locale === 'uk' ? '/uk' : '/');
    const verify = panel.getByRole('button', {name: copy.Newsletter.verify});
    await verify.waitFor();
    assert.equal(await panel.getByRole('button', {name: copy.Newsletter.subscribe, exact: true}).count(), 0);
    for (const theme of ['light', 'dark']) {
      const toggle = page.getByRole('button', {name: theme === 'dark' ? copy.Home.switchToDark : copy.Home.switchToLight});
      if (await toggle.isVisible()) await toggle.click();
      await page.locator('html.' + theme).waitFor();
      for (const width of [320, 375, 376, 439, 440, 441, 599, 600, 703, 704, 705, 768, 1199, 1200, 1280, 1281, 1512, 1536, 1576, 1920]) {
        await page.setViewportSize({width, height: 900});
        const sizes = await panel.evaluate(root => {
          const rect = root.getBoundingClientRect();
          const field = root.querySelector('input')!.getBoundingClientRect();
          const button = root.querySelector('button')!;
          const action = button.getBoundingClientRect();
          const icon = button.querySelector('svg')!.getBoundingClientRect();
          const label = [...button.querySelectorAll('span')].find(span => span.clientWidth > 0)!.getBoundingClientRect();
          const padded = icon.left - action.left >= 16 && action.right - label.right >= 16;
          const inside = [...root.querySelectorAll('button, input, h2')].every(item => {
            const box = item.getBoundingClientRect();
            return item.scrollWidth <= item.clientWidth + 1 && box.left >= rect.left && box.right <= rect.right;
          });
          return {inside, padded, width: rect.width, height: rect.height, field: field.width, button: action.height,
            singleLine: getComputedStyle(button).whiteSpace === 'nowrap'};
        });
        assert.ok(sizes.inside && sizes.padded && sizes.singleLine, 'Newsletter controls fit at ' + width + ' ' + locale + ' ' + JSON.stringify(sizes));
        if (width === 1920) assert.deepEqual(sizes, {inside: true, padded: true, width: 1512, height: 98, field: 280, button: 40, singleLine: true});
        if (locale === 'uk' && (width === 320 || width === 1920)) {
          await page.evaluate(() => document.fonts.ready);
          await panel.screenshot({path: join(artifacts, 'newsletter-' + width + '-' + theme + '.png')});
        }
      }
    }
  }
  const t = en.Newsletter;
  const identity = await (await page.request.get('/api/auth/get-session')).json();
  const contact = panel.getByRole('textbox', {name: en.Auth.email});
  assert.equal(await contact.inputValue(), '');
  await contact.fill(email);
  await panel.getByRole('button', {name: t.verify}).click();
  const dialog = page.getByRole('dialog', {name: t.confirm});
  await enterLocalCode(dialog, 'newsletter-verification', email, identity.user.id);
  await dialog.getByRole('button', {name: t.confirm}).click();
  await panel.getByText(t.verified).waitFor();
  await checkSubscription(page, panel, artifacts);
  assert.equal((await (await page.request.get('/api/auth/get-session')).json()).user.id, identity.user.id);
}
