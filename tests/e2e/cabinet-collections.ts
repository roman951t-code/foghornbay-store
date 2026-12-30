import assert from 'node:assert/strict';
import {join} from 'node:path';
import type {Client} from 'pg';
import type {Locator, Page} from 'playwright-core';
import {checkCancel} from './storefront-controls';
import {checkPageFonts} from './typography';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';

const widths = [320, 390, 535, 536, 551, 552, 805, 806, 1059, 1060, 1270, 1313, 1314, 1411, 1412, 1440, 1535, 1536, 1920];

async function checkReviewSections(card: Locator) {
  assert.ok(await card.locator('.review-content dl').evaluate(list => {
    const parts = [...list.children];
    return parts.length === 3 && parts.every((part, i) => {
      const heading = part.querySelector('dt')!;
      const text = part.querySelector('dd')!;
      const gap = i ? part.getBoundingClientRect().top - parts[i - 1].getBoundingClientRect().bottom : 0;
      return (!i || Math.abs(gap - 24) < 1) && heading.querySelector('svg[aria-hidden=true]') &&
        text.getBoundingClientRect().top - heading.getBoundingClientRect().bottom >= 4 &&
        text.scrollWidth <= text.clientWidth && text.getBoundingClientRect().right <= list.getBoundingClientRect().right + 1;
    });
  }), 'Three review sections with aligned, wrapping text and 24 px gaps');
}

export async function checkCabinetCollections(page: Page, email: string, artifacts: string, sql: Client) {
  const seeded = await sql.query(`INSERT INTO "Review" ("customerId","productId",locale,"ratingHalfSteps",comment,advantages,disadvantages,status)
    SELECT c.id,p.id,'en',9,'Comfortable for a full working day.','Even light across the desk.','The cable could be longer.','PUBLISHED'
    FROM "Customer" c JOIN "User" u ON u.id=c."userId" CROSS JOIN "Product" p WHERE u.email=$1 AND p.slug='deskbeam' RETURNING id`, [email]);
  assert.equal(seeded.rowCount, 1);
  const discount = await sql.query(`INSERT INTO "VariantMarkdown" ("variantId","basisPoints") SELECT id,1000 FROM "ProductVariant"
    WHERE sku='FB-DBM-STD' ON CONFLICT DO NOTHING RETURNING "variantId"`);
  try {
    for (const [prefix, copy] of [['', en], ['/uk', uk]] as const) {
      for (const tab of ['feedback', 'wishlist']) {
        await page.goto(prefix + (tab === 'feedback' ? '/cabinet/feedback' : '/wishlist'));
        const panel = page.locator('.cabinet-collection:visible');
        await panel.locator('.profile-nav [aria-current="page"]').waitFor();
        if (tab === 'feedback') {
          const product = panel.locator('.cabinet-review-product');
          assert.equal(await product.locator('a').getAttribute('href'), prefix + '/p/deskbeam?sku=FB-DBM-STD#reviews');
          await product.getByText(copy.Cart.sku.replace('{sku}', 'FB-DBM-STD'), {exact: true}).waitFor();
          await panel.locator('summary').press('Enter');
          await panel.getByRole('button', {name: copy.Reviews.edit}).focus();
          await panel.getByRole('tooltip', {name: copy.Reviews.edit}).waitFor();
          await page.keyboard.press('Tab');
          await panel.getByRole('button', {name: copy.Reviews.delete}).and(page.locator(':focus')).waitFor();
          await panel.getByRole('tooltip', {name: copy.Reviews.delete}).waitFor();
          await page.keyboard.press('Escape');
          await panel.locator('summary').focus();
          await panel.locator('.cabinet-review-price del').waitFor();
          assert.ok((await panel.locator('.cabinet-review-byline > span').innerText()).trim());
        } else {
          await panel.getByRole('combobox', {name: copy.Listing.sort}).selectOption('price-asc');
          await page.waitForURL(url => url.searchParams.get('sort') === 'price-asc');
          await panel.locator('.cabinet-products li').first().waitFor();
          assert.equal(await panel.locator('.filter-collections').count(), 0);
          const cards = await panel.locator('.cabinet-products [data-product]').evaluateAll(items => items.map(item => item.getAttribute('data-product')));
          assert.deepEqual(cards, ['deskbeam', 'pulse-arc', 'arco-studio']);
          const share = panel.getByRole('button', {name: copy.Wishlist.share});
          await page.evaluate(() => {
            Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {
              async writeText(value: string) { document.body.dataset.copiedLink = value; }
            }});
          });
          await share.click();
          const dialog = page.getByRole('dialog');
          await dialog.getByRole('button', {name: copy.Wishlist.copy, exact: true}).click();
          await dialog.getByText(copy.Wishlist.copied, {exact: true}).waitFor();
          const copied = await page.evaluate(() => document.body.dataset.copiedLink);
          assert.ok(copied);
          assert.equal(copied, new URL(prefix + '/wishlist?shared=arco-studio.deskbeam.pulse-arc', page.url()).href);
          const visitor = await page.context().browser()!.newPage({reducedMotion: 'reduce'});
          try {
            assert.equal((await visitor.goto(copied))?.status(), 200);
            await visitor.getByRole('heading', {name: copy.Wishlist.sharedTitle}).waitFor();
            const received = await visitor.locator('.cabinet-products [data-product]').evaluateAll(items =>
              items.map(item => item.getAttribute('data-product')));
            assert.deepEqual(received.sort(), [...cards].sort());
            assert.equal(await visitor.locator('.wishlist-toolbar').count(), 0);
            await visitor.goto(new URL(prefix + '/wishlist', copied).href);
            await visitor.getByRole('heading', {name: copy.Wishlist.empty}).waitFor();
          } finally {await visitor.close();}
          await dialog.locator('summary').click();
          const links = await dialog.getByRole('textbox', {name: copy.Wishlist.publicLinks}).inputValue();
          const urls = links.split('\n').map(line => new URL(line));
          assert.deepEqual(urls.map(url => url.pathname).sort(), ['arco-studio','deskbeam','pulse-arc'].map(slug => prefix + '/p/' + slug));
          await page.keyboard.press('Escape');
          await panel.getByRole('button', {name: copy.Wishlist.clear, exact: true}).click();
          const cancel = page.getByRole('alertdialog').getByRole('button', {name: copy.Reviews.cancel});
          await checkCancel(cancel);
          await cancel.click();
        }
        await panel.getByRole('combobox', {name: copy.Listing.perPage}).selectOption('8');
        await page.waitForURL(url => url.searchParams.get('perPage') === '8');
        const params = new URL(page.url()).searchParams;
        assert.equal(params.has('page'), false);
        if (tab === 'wishlist') assert.equal(params.get('sort'), 'price-asc');
        if (tab === 'feedback' && (await panel.locator('details').getAttribute('open')) === null) await panel.locator('summary').press('Enter');
        await panel.locator(tab === 'feedback' ? '.review-content' : '.cabinet-products').waitFor();
        await checkPageFonts(page);
        for (const theme of ['light', 'dark']) {
          const toggle = page.getByRole('button', {name: theme === 'dark' ? copy.Home.switchToDark : copy.Home.switchToLight});
          if (await toggle.isVisible()) await toggle.click();
          await page.locator('html.' + theme).waitFor();
          const stars = panel.locator('.rating-stars:visible').filter({has: page.locator('span')}).first();
          const cardStar = theme === 'dark' ? 'rgb(115, 117, 129)' : 'rgb(161, 161, 170)';
          assert.deepEqual(await stars.evaluate(el => [
            getComputedStyle(el.querySelector('svg')!).fill, getComputedStyle(el.querySelector(':scope > span > svg')!).fill
          ]), [tab === 'wishlist' ? cardStar : 'rgb(211, 211, 211)', theme === 'dark' ? 'rgb(253, 224, 71)' : 'rgb(234, 88, 12)']);
          if (tab === 'feedback') assert.equal(await stars.locator('span').evaluate(el => el.style.width), '90%');
          for (const width of widths) {
            await page.setViewportSize({width, height: 1500});
            const fit = await panel.evaluate(root => {
              const [edit, remove] = [...root.querySelectorAll('.review-tools button')].map(el => el.getBoundingClientRect());
              if (edit && (!remove || edit.x !== remove.x || remove.top - edit.bottom !== 8)) return false;
              const size = root.querySelector<HTMLSelectElement>('.cabinet-pages select')!;
              const height = matchMedia('(pointer: coarse), (max-width: 47.99rem)').matches ? 44 : 36;
              if (size.offsetWidth !== 62 || size.offsetHeight !== height) return false;
              const select = root.querySelector<HTMLSelectElement>('.wishlist-toolbar select');
              if (select) {
                const grid = root.querySelector('.cabinet-products')!;
                const columns = 1 + [552, 806, 1060, 1314, 1536].filter(min => innerWidth >= min).length;
                const expected = Math.min(columns === 1 ? Infinity : 300, (grid.clientWidth + 8) / columns - 8);
                if (![...grid.querySelectorAll('.product-card')].every(card =>
                  Math.abs(card.getBoundingClientRect().width - expected) < 1 && card.clientWidth >= 238)) return false;
                if (select.offsetHeight !== height || (innerWidth >= 368 && select.offsetWidth !== 240)) return false;
                const style = getComputedStyle(select);
                const context = document.createElement('canvas').getContext('2d')!;
                context.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
                const room = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
                if ([...select.options].some(option => context.measureText(option.text).width > room)) return false;
              }
              return document.documentElement.scrollWidth <= innerWidth &&
                [...root.querySelectorAll<HTMLElement>('button, a, select')].filter(el => el.getClientRects().length).every(el =>
                  el.getBoundingClientRect().right <= innerWidth + 1 && el.getBoundingClientRect().left >= -1 &&
                  (el.tagName !== 'BUTTON' || !el.innerText.trim() || el.scrollWidth <= el.clientWidth + 1));
            });
            assert.ok(fit, [prefix, tab, theme, width].join(' '));
            if (tab === 'feedback' && [320, 806, 1440].includes(width)) await checkReviewSections(panel);
            if (prefix && (width === 390 || width === 1270)) {
              await page.evaluate(() => {window.scrollTo(0, 0); return document.fonts.ready;});
              await panel.screenshot({path: join(artifacts, 'collections-' + tab + '-' + theme + '-' + width + '.png'), animations: 'disabled'});
            }
          }
        }
      }
    }
    await page.goto('/uk/p/deskbeam#reviews');
    const published = page.locator('[data-public-review]:visible').filter({hasText: 'Comfortable for a full working day.'});
    await published.waitFor();
    for (const theme of ['light', 'dark']) {
      const toggle = page.getByRole('button', {name: theme === 'dark' ? uk.Home.switchToDark : uk.Home.switchToLight});
      if (await toggle.isVisible()) await toggle.click();
      await page.locator('html.' + theme).waitFor();
      for (const width of [320, 1440]) {
        await page.setViewportSize({width, height: 1050});
        await checkReviewSections(published);
        await published.evaluate(el => el.scrollIntoView({block: 'center', behavior: 'instant'}));
        const bar = await page.locator('.detail-buy-bar').boundingBox();
        const review = (await published.boundingBox())!;
        if (bar) assert.ok(review.y + review.height < bar.y);
        await published.screenshot({path: join(artifacts, 'review-' + theme + '-' + width + '.png'), animations: 'disabled'});
      }
    }
    await page.goto('/cabinet/feedback');
    const card = page.locator('.cabinet-review:visible');
    await card.locator('summary').press('Enter');
    await card.getByRole('button', {name: en.Reviews.edit}).click();
    const edit = page.getByRole('dialog');
    await edit.locator('[name=advantages]').fill('');
    await edit.locator('[name=disadvantages]').fill('');
    const comment = 'Edited after a second working day.\n' + 'A'.repeat(100);
    await edit.locator('[name=comment]').fill(comment);
    await edit.getByRole('button', {name: en.Reviews.save}).click();
    await card.getByText(comment).waitFor();
    await page.setViewportSize({width: 320, height: 900});
    assert.deepEqual(await card.locator('dt').allTextContents(), [en.Reviews.comment]);
    assert.ok(await card.locator('dd').evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.setViewportSize({width: 1440, height: 1050});
    await card.getByRole('button', {name: en.Reviews.delete}).click();
    await checkCancel(page.getByRole('dialog').getByRole('button', {name: en.Reviews.cancel}));
    await page.getByRole('dialog').getByRole('button', {name: en.Reviews.delete}).click();
    const empty = page.getByRole('region', {name: en.Reviews.empty, exact: true});
    await empty.getByRole('heading', {name: en.Reviews.empty, exact: true}).waitFor();
    const icon = empty.locator('svg[aria-hidden=true]');
    assert.equal(await icon.evaluate(svg => svg.getBoundingClientRect().width), 40);
    assert.equal(await icon.innerHTML(), await page.locator('.profile-nav [aria-current=page] svg').innerHTML());
    await page.goto('/wishlist');
  } finally {
    if (discount.rowCount) await sql.query('DELETE FROM "VariantMarkdown" WHERE "variantId"=$1', [discount.rows[0].variantId]);
  }
}
