import {describe, expect, it} from 'vitest';
import {summary, traffic, withinBudget, type Sample} from '../../scripts/mixed-load/metrics';
import {isListingQuery} from '../../scripts/mixed-load/observe.mjs';

function sample(ms: number): Sample {
  return {route: 'search', ms, status: 200, peak: 2, errors: [], waits: [1, 3],
    statements: 2, reads: 2, transactions: 0, bytes: 400, bodyBytes: 600};
}

describe('mixed traffic measurements', () => {
  it('recognizes the listing plan with or without a leading new arrivals scope', () => {
    const scopes = 'localized_attributes AS (SELECT 1), scoped_products AS (SELECT 2) SELECT * FROM scoped_products';
    expect(isListingQuery('WITH ' + scopes)).toBe(true);
    expect(isListingQuery('\n  WITH newest AS (SELECT 3), ' + scopes)).toBe(true);
    expect(isListingQuery('WITH newest AS (SELECT 3) SELECT * FROM newest')).toBe(false);
    expect(isListingQuery('EXPLAIN WITH ' + scopes)).toBe(false);
  });

  it('uses nearest-rank percentiles and compares the unrounded p95 to an inclusive ceiling', () => {
    const samples = Array.from({length: 20}, (_, i) => sample((i + 1) * 10)).reverse();
    expect(summary(samples)).toMatchObject({n: 20, p50: 100, p95: 190, max: 200, waitP95: 3, unexpected: 0});
    expect(withinBudget(samples, 190)).toBe(true);
    samples[1].ms += 0.001;
    expect(withinBudget(samples, 190)).toBe(false);
  });

  it('rejects empty evidence, pool overruns and unexpected failures even with fast responses', () => {
    expect(withinBudget([], 300)).toBe(false);
    for (const change of [{status: 429}, {status: 503}, {errors: ['40001']}, {peak: 6}]) {
      expect(withinBudget([{...sample(1), ...change}], 300)).toBe(false);
    }
  });

  it('counts the last burst and detects a sixth start in any rolling second', () => {
    expect(traffic([0, 0, 0, 0, 0, 1000, 1000, 1000, 1000, 1000], 1190)).toEqual({n: 10, ms: 2000, rps: 5});
    expect(() => traffic([0, 1, 2, 3, 4, 1000, 1000], 5000)).toThrow();
    expect(traffic([0, 0, 0, 0, 0], 1250).rps).toBe(4);
  });
});
