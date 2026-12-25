import assert from 'node:assert/strict';
import type {Locator} from 'playwright-core';

export async function checkCancel(button: Locator) {
  await button.waitFor();
  const style = await button.evaluate(el => {
    const css = getComputedStyle(el);
    return {dark: document.documentElement.classList.contains('dark'), border: css.borderColor,
      radius: css.borderRadius, size: css.fontSize, fits: el.scrollWidth <= el.clientWidth + 1,
      reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, duration: css.transitionDuration,
      focus: el.matches(':focus-visible') ? css.outlineStyle : undefined};
  });
  assert.equal(style.border, style.dark ? 'rgb(113, 113, 122)' : 'rgb(212, 212, 216)');
  assert.equal(style.radius, '6px');
  assert.equal(style.size, button.page().viewportSize()!.width < 1200 ? '15px' : '14px');
  assert.ok(style.fits);
  if (style.reduced) assert.equal(style.duration, '0s');
  if (style.focus) assert.equal(style.focus, 'solid');
}

export async function checkMiddleName(panel: Locator, label: string) {
  const input = panel.getByRole('textbox', {name: label, exact: true});
  assert.equal(await input.getAttribute('name'), 'middle');
  assert.equal(await input.getAttribute('required'), null);
}

export async function checkSelection(field: Locator) {
  const {dark, colors} = await field.evaluate(el => ({
    dark: document.documentElement.classList.contains('dark'),
    colors: [el, document.body].map(node => getComputedStyle(node, '::selection').backgroundColor)
  }));
  const gray = dark ? 'rgba(63, 63, 70, 0.8)' : 'rgba(212, 212, 216, 0.8)';
  assert.deepEqual(colors, [gray, gray]);
}
