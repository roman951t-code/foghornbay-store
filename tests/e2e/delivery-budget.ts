import assert from 'node:assert/strict';

export const deliveryTrials = 4;
export const deliveryLimits = {lcp: 2500, cls: 0.1, interaction: 200, js: 350 * 1024};

type Measurement = {
  trial: number; theme: string; lcp: number; cls: number; interaction: number; bytes: {js: number};
};

// Nearest rank on unrounded values. Never combine repeat visits or locales with a cold run.
export function p75(values: number[]) {
  assert.ok(values.length && values.every(value => Number.isFinite(value) && value >= 0));
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.75) - 1];
}

export function checkBudget(group: Measurement[]) {
  assert.deepEqual(group.map(s => s.trial), [1, 2, 3, 4]);
  assert.deepEqual(group.map(s => s.theme), ['light', 'dark', 'light', 'dark']);
  const observed = {
    lcp: p75(group.map(s => s.lcp)), cls: p75(group.map(s => s.cls)),
    interaction: p75(group.map(s => s.interaction)), js: p75(group.map(s => s.bytes.js))
  };
  const keys = Object.keys(deliveryLimits) as (keyof typeof deliveryLimits)[];
  return {observed, exceeded: keys.filter(key => observed[key] > deliveryLimits[key])};
}
