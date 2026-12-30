import {describe, expect, it} from 'vitest';
import {checkBudget, deliveryLimits, p75} from '../e2e/delivery-budget';

const runs = () => Array.from({length: 4}, (_, i) => ({trial: i + 1, theme: i % 2 ? 'dark' : 'light',
  lcp: deliveryLimits.lcp, cls: deliveryLimits.cls, interaction: deliveryLimits.interaction,
  bytes: {js: deliveryLimits.js}}));

describe('browser delivery budgets', () => {
  it('uses nearest rank without rounding and permits each exact limit', () => {
    expect(p75([21, 4, 19, 1])).toEqual(19);
    expect(checkBudget(runs()).exceeded).toEqual([]);
    const samples = runs();
    for (const sample of samples.slice(2)) {
      sample.lcp += 0.01;
      sample.cls += 0.00001;
      sample.interaction += 1;
      sample.bytes.js += 1;
    }
    expect(checkBudget(samples).exceeded).toEqual(['lcp', 'cls', 'interaction', 'js']);
  });

  it('refuses missing, invalid and single-theme evidence', () => {
    for (const input of [[], [0, NaN], [0, Infinity], [-1, 0]]) expect(() => p75(input)).toThrow();
    expect(() => checkBudget(runs().slice(1))).toThrow();
    expect(() => checkBudget(runs().map(s => ({...s, theme: 'light'})))).toThrow();
  });
});
