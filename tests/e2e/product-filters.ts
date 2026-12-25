import assert from 'node:assert/strict';
import {join} from 'node:path';
import type {Page} from 'playwright-core';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import {categories as enCategories} from '../../prisma/fixtures/demo/catalog.en.json';
import {categories as ukCategories} from '../../prisma/fixtures/demo/catalog.uk.json';
import {checkTypography} from './typography';

async function checkGrid(page: Page) {
  for (const width of [320, 531, 532, 533, 779, 780, 783, 784, 959, 960, 961, 1096, 1099, 1100, 1343, 1344, 1440, 1535, 1536, 1920]) {
    await page.setViewportSize({width, height: 900});
    const grid = await page.locator('main section.listing-results:visible .product-grid').evaluate(el => {
      const style = getComputedStyle(el);
      const cards = [...el.querySelectorAll('.product-card')].map(card => card.getBoundingClientRect().width);
      return {available: el.clientWidth, columns: style.gridTemplateColumns.split(' ').length,
        gap: style.columnGap, min: Math.min(...cards), max: Math.max(...cards), fits: el.scrollWidth <= el.clientWidth};
    });
    const columns = width < 532 ? 1 : Math.min(width < 1344 ? 3 : 4, Math.floor((grid.available + 8) / 248));
    assert.equal(grid.columns, columns, String(width));
    assert.equal(grid.gap, '8px');
    assert.ok(grid.fits && grid.min >= 240 && (columns === 1 ? grid.max === grid.available : grid.max <= 300),
      width + ' ' + JSON.stringify(grid));
  }
}

async function checkStickyFilters(page: Page) {
  const sidebar = page.locator('.listing-sidebar:visible');
  await page.setViewportSize({width: 960, height: 1119});
  assert.equal(await sidebar.evaluate(el => getComputedStyle(el).position), 'static');
  await page.setViewportSize({width: 960, height: 1120});
  const layout = await sidebar.evaluate(el => {
    const panel = el.querySelector('.listing-filters')!;
    const start = el.parentElement!.getBoundingClientRect().top + window.scrollY;
    window.scrollTo({top: start + 100, behavior: 'instant'});
    const pinned = el.getBoundingClientRect().top;
    window.scrollTo({top: document.documentElement.scrollHeight, behavior: 'instant'});
    const bottom = el.getBoundingClientRect().bottom;
    window.scrollTo({top: 0, behavior: 'instant'});
    return {pinned, endVisible: bottom <= innerHeight, fits: panel.scrollHeight <= panel.clientHeight + 1};
  });
  assert.deepEqual(layout, {pinned: 88, endVisible: true, fits: true});
}

export async function checkProductFilters(page: Page, _email: string, artifacts: string) {
  const sidebar = page.locator('.listing-filters:visible');
  const drawer = page.locator('.filter-drawer:visible');
  await page.goto('/c/electronics?sort=price-asc&perPage=20&feature=a&feature=b');
  const results = page.locator('section.listing-results:visible');
  const pager = results.locator('.cabinet-pages');
  const numbers = pager.locator('.page-numbers > a, .page-numbers [aria-hidden=true]');
  assert.deepEqual(await numbers.allInnerTexts(), ['1', '2', '3']);
  assert.equal(await pager.locator('select').inputValue(), '20');
  assert.deepEqual(await pager.locator('option').allTextContents(), ['8', '10', '12', '16', '20', '24', '32', '40', '50']);
  assert.ok(await pager.getByRole('button', {name: en.Listing.previous}).isDisabled());
  const cards = results.locator('.product-card');
  const soldOut = results.getByText(en.ProductCard.soldOut, {exact: true});
  for (const number of [1, 2]) {
    assert.equal(await cards.count(), 20);
    assert.equal(await soldOut.count(), 0);
    await results.locator('a[rel=next]').click();
    await page.waitForURL(url => url.searchParams.get('page') === String(number + 1));
    const label = en.Listing.page.replace('{page}', String(number + 1)).replace('{pages}', '3');
    await pager.locator('[aria-current=page] > [aria-hidden=true]').filter({hasText: String(number + 1)}).waitFor();
    assert.equal(await pager.locator('[aria-current=page] .sr-only').textContent(), label);
    assert.deepEqual(new URL(page.url()).searchParams.getAll('feature'), ['a', 'b']);
  }
  assert.equal(await soldOut.count(), 2);
  assert.equal(await cards.locator('.card-cart-action').count(), 0);
  const findSimilar = cards.getByRole('link', {name: en.ProductDetail.findSimilar});
  assert.equal(await findSimilar.count(), 2);
  assert.ok(await findSimilar.evaluateAll(links => links.every(link =>
    link.getAttribute('href')?.startsWith('/c/') && link.getAttribute('href')?.endsWith('?inStock=1') &&
    link.querySelector('svg[aria-hidden=true]') && !link.hasAttribute('aria-pressed'))));
  assert.deepEqual((await cards.evaluateAll(items => items.map(item => item.getAttribute('data-product')))).sort(),
    ['mint-instant', 'tick-display']);
  const clockLink = results.locator('[data-product="tick-display"]').getByRole('link', {name: en.ProductDetail.findSimilar});
  assert.equal(await clockLink.getAttribute('href'), '/c/electronics/home-and-desk?inStock=1');
  assert.ok(await pager.getByRole('button', {name: en.Listing.next}).isDisabled());
  await pager.locator('select').selectOption('8');
  await page.waitForURL(url => !url.searchParams.has('page') && url.searchParams.get('perPage') === '8');
  assert.equal(new URL(page.url()).searchParams.get('sort'), 'price-asc');
  await numbers.nth(4).waitFor();
  assert.deepEqual(await numbers.allInnerTexts(), ['1', '2', '3', '4', '5']);
  await numbers.nth(4).click();
  await page.waitForURL(url => url.searchParams.get('page') === '5');
  await pager.locator('[aria-current=page] > [aria-hidden=true]').filter({hasText: '5'}).waitFor();
  assert.deepEqual(await numbers.allInnerTexts(), ['2', '3', '4', '5', '6']);
  assert.deepEqual(new URL(page.url()).searchParams.getAll('feature'), ['a', 'b']);
  await page.goBack();
  await pager.locator('[aria-current=page] > [aria-hidden=true]').filter({hasText: '1'}).waitFor();
  await page.goBack();
  await pager.locator('[aria-current=page] > [aria-hidden=true]').filter({hasText: '3'}).waitFor();
  await page.locator('main').focus();
  assert.equal(await page.locator('main').evaluate(el => getComputedStyle(el).outlineStyle), 'none');
  for (const [path, copy] of [['/catalog', en], ['/uk/catalog', uk]] as const) {
    await page.goto(path);
    for (const theme of ['light', 'dark']) {
      const toggle = page.getByRole('button', {name: theme === 'dark' ? copy.Home.switchToDark : copy.Home.switchToLight});
      if (await toggle.isVisible()) await toggle.click();
      await page.locator('html.' + theme).waitFor();
      await checkGrid(page);
      await checkStickyFilters(page);
      for (const width of [320, 959, 960, 961, 1440]) {
        await page.setViewportSize({width, height: 900});
        await checkTypography(page);
        const mobile = width < 960;
        assert.equal(await sidebar.isVisible(), !mobile);
        const trigger = page.getByRole('button', {name: copy.Listing.filters, exact: true});
        assert.equal(await trigger.isVisible(), mobile);
        if (!mobile) {
          const layout = await sidebar.evaluate(panel => ({
            position: getComputedStyle(panel.closest('aside')!).position,
            fits: panel.scrollHeight <= panel.clientHeight + 1
          }));
          assert.deepEqual(layout, {position: 'static', fits: true});
        }
        if (mobile) {
          const button = await trigger.boundingBox();
          const listing = await results.boundingBox();
          assert.ok(button && listing && button.width < listing.width);
          assert.ok(Math.abs(button.x + button.width - listing.x - listing.width) < 1);
          await trigger.click();
        }
        const panel = mobile ? drawer : sidebar;
        await panel.getByRole('slider', {name: copy.Listing.max, exact: true}).waitFor();
        assert.equal(await panel.locator('.filter-stack > :first-child').evaluate(node => node.matches('.filter-directory')), true);
        if (width === 1440 || width === 320) {
          const categories = path === '/uk/catalog' ? ukCategories : enCategories;
          const tree = panel.locator('.filter-directory');
          const collections = tree.locator('.filter-collections');
          assert.equal(await collections.evaluate(node => getComputedStyle(node).marginBlockStart), '16px');
          assert.ok(await tree.locator('.filter-parent-link').first().evaluate(link =>
            getComputedStyle(link).fontSize === getComputedStyle(link.nextElementSibling!.querySelector('summary, a')!).fontSize));
          await collections.getByRole('heading', {name: copy.ProductCard.collections, exact: true}).waitFor();
          assert.equal(await collections.locator('a[aria-current]').count(), 0);
          const collectionLinks = collections.getByRole('link');
          assert.equal(await collectionLinks.count(), 5);
          assert.equal(await collectionLinks.first().innerText(), copy.Directory.promotional);
          assert.equal(await collections.locator('a[href*="demo-game-night"]').count(), 0);
          assert.ok(await collections.getByRole('link').evaluateAll(links => links.every(link => {
            const rect = link.getBoundingClientRect();
            return rect.height >= 44 && link.scrollWidth <= link.clientWidth && rect.right <= innerWidth &&
              link.querySelector('.collection-icon[aria-hidden=true] svg') && /\?(collection=|promotional=1&inStock=1)/.test(link.getAttribute('href') ?? '');
          })));
          for (const category of [categories.computing, categories.input]) {
            const branch = tree.getByText(category.name, {exact: true});
            if (mobile) await branch.tap();
            else await branch.press('Enter');
          }
          const leaf = tree.getByRole('link', {name: categories.keyboards.name, exact: true});
          await leaf.waitFor();
          assert.ok(await leaf.evaluate(link => {
            const branch = link.closest('.filter-children')!;
            const parent = branch.parentElement!.querySelector('summary')!;
            return getComputedStyle(branch).borderInlineStartWidth === '1px' &&
              link.getBoundingClientRect().left > parent.getBoundingClientRect().left &&
              link.getBoundingClientRect().right <= innerWidth;
          }));
          for (const category of [categories.input, categories.computing]) {
            await tree.getByText(category.name, {exact: true}).click();
          }
        }
        assert.ok(await panel.evaluate(el => document.documentElement.scrollWidth <= innerWidth &&
          [...el.querySelectorAll('fieldset, input, summary, .filter-option, button')].every(child => {
            const rect = child.getBoundingClientRect();
            return !rect.width || rect.left >= -1 && rect.right <= innerWidth + 1;
          })), path + ' ' + theme + ' ' + width);
        if (path === '/uk/catalog' && (width === 1440 || width === 320)) {
          await panel.locator('.filter-attribute summary').first().click();
          if (mobile) await panel.locator('.filter-price').scrollIntoViewIfNeeded();
          else {
            const fullHeight = await panel.evaluate(el => el.scrollHeight);
            await page.setViewportSize({width, height: fullHeight + 480});
            await page.evaluate(() => window.scrollTo({top: 0, behavior: 'instant'}));
          }
          await page.evaluate(() => document.fonts.ready);
          await panel.screenshot({path: join(artifacts, 'filters-' + (mobile ? 'phone-' : 'sidebar-') + theme + '.png'), animations: 'disabled'});
          await panel.locator('.filter-attribute summary').first().click();
        }
        if (mobile) await drawer.getByRole('button', {name: copy.Listing.closeFilters}).click();
      }
    }
  }

  for (const path of ['/catalog?q=arco', '/catalog?new=1', '/c/electronics', '/c/electronics/home-and-desk']) {
    await page.goto(path);
    const links = sidebar.locator('.filter-collections a');
    assert.equal(await links.count(), 5);
    assert.equal(await links.and(page.locator('[aria-current]')).count(), 0);
    await links.first().press('Enter');
    await page.waitForURL('/catalog?promotional=1&inStock=1');
    await sidebar.locator('.filter-collections a[aria-current=page]').filter({hasText: en.Directory.promotional}).waitFor();
    assert.equal(await sidebar.locator('.filter-collections a[aria-current]').count(), 1);
  }
  await page.setViewportSize({width: 320, height: 900});
  await page.getByRole('button', {name: en.Listing.filters, exact: true}).tap();
  await drawer.locator('.filter-collections a').nth(1).tap();
  await page.waitForURL('/catalog?collection=demo-desk-essentials');
  await drawer.waitFor({state: 'hidden'});
  await page.getByRole('button', {name: en.Listing.filters, exact: true}).tap();
  assert.equal(await drawer.locator('.filter-collections a[aria-current=page]').getAttribute('href'),
    '/catalog?collection=demo-desk-essentials');
  await drawer.getByRole('button', {name: en.Listing.closeFilters}).tap();
  await page.setViewportSize({width: 1440, height: 900});
  await page.goto('/catalog?perPage=2&page=2');
  assert.equal(await pager.locator('select').inputValue(), '2');
  const price = sidebar.locator('.filter-price');
  const ceiling = await price.locator('[name=max]').getAttribute('placeholder');
  await price.locator('[name=max]').fill('0.01');
  await page.waitForURL(url => url.searchParams.get('max') === '0.01' && !url.searchParams.has('page'));
  assert.equal(new URL(page.url()).searchParams.get('perPage'), '2');
  await page.getByText(en.Listing.empty, {exact: true}).waitFor();
  assert.equal(await price.locator('[name=max]').getAttribute('placeholder'), ceiling);
  await price.locator('[name=min]').fill('12');
  await price.locator('[name=min]').press('Enter');
  await price.getByRole('alert').waitFor();
  assert.ok(!new URL(page.url()).searchParams.has('min'));
  await price.locator('[name=min]').fill('');
  await price.locator('.price-rail').scrollIntoViewIfNeeded();
  const track = (await price.locator('.price-rail').boundingBox())!;
  assert.ok(track.width > 100);
  await page.mouse.move(track.x + 2, track.y + track.height / 2);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width, track.y + track.height / 2, {steps: 5});
  await page.mouse.up();
  await page.waitForURL(url => !url.searchParams.has('max'));
  await sidebar.getByRole('slider', {name: en.Listing.min, exact: true}).press('ArrowRight');
  await page.waitForURL(url => url.searchParams.get('min') === '0.01');
  await page.goBack();
  await page.waitForURL(url => !url.searchParams.has('min'));
  await page.goForward();
  await page.waitForURL(url => url.searchParams.get('min') === '0.01');
  assert.equal(await price.locator('[name=min]').inputValue(), '0.01');

  await price.locator('[name=max]').fill('0.01');
  await page.waitForURL(url => url.searchParams.get('max') === '0.01');
  await price.locator('.price-rail').scrollIntoViewIfNeeded();
  const overlap = (await price.locator('.price-rail').boundingBox())!;
  await page.mouse.move(overlap.x, overlap.y + overlap.height / 2);
  await page.mouse.down();
  await page.mouse.move(overlap.x + overlap.width + 1, overlap.y + overlap.height / 2, {steps: 4});
  await page.mouse.up();
  await page.waitForURL(url => !url.searchParams.has('max') && url.searchParams.get('min') === '0.01');

  await page.setViewportSize({width: 320, height: 800});
  await page.getByRole('button', {name: en.Listing.filters}).tap();
  const touchRail = drawer.locator('.price-rail');
  await touchRail.scrollIntoViewIfNeeded();
  const box = (await touchRail.boundingBox())!;
  await page.touchscreen.tap(box.x + box.width * .75, box.y + box.height / 2);
  await page.waitForURL(url => url.searchParams.has('max'));
  await page.touchscreen.tap(Math.ceil(box.x + box.width) + 1, box.y + box.height / 2);
  await page.waitForURL(url => !url.searchParams.has('max'));
  const group = drawer.locator('.filter-attribute').filter({has: page.locator('input[name="attr.connection"]')});
  await group.locator('summary').tap();
  const choices = group.locator('input[name="attr.connection"]');
  await choices.nth(0).check();
  await choices.nth(1).check();
  await page.waitForURL(url => url.searchParams.getAll('attr.connection').length === 2);
  const selected = page.locator('.active-filter[href*="attr.connection="]');
  const firstValue = await choices.nth(0).inputValue();
  const secondValue = await choices.nth(1).inputValue();
  await selected.nth(1).waitFor({state: 'attached'});
  const retained = await selected.evaluateAll(links => links.map(link =>
    new URL(link.getAttribute('href')!, location.href).searchParams.getAll('attr.connection')));
  assert.ok(retained.some(values => values.length === 1 && values[0] === firstValue));
  assert.ok(retained.some(values => values.length === 1 && values[0] === secondValue));
  await drawer.getByRole('radio', {name: en.Listing.outOfStock}).check();
  await page.waitForURL(url => url.searchParams.get('inStock') === 'out');
  await group.getByRole('checkbox', {name: en.Listing.all, exact: true}).check();
  await page.waitForURL(url => !url.searchParams.has('attr.connection'));
  await drawer.getByRole('radio', {name: en.Listing['price-desc'], exact: true}).check();
  await page.waitForURL(url => url.searchParams.get('sort') === 'price-desc');
  assert.ok(await drawer.isVisible());
  await drawer.getByRole('button', {name: en.Listing.closeFilters}).tap();
  await page.getByRole('link', {name: en.Listing.clear, exact: true}).click();
  await page.waitForURL(url => url.searchParams.size === 2 && url.searchParams.get('perPage') === '2' && url.searchParams.get('sort') === 'price-desc');
}
