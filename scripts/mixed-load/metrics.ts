import assert from 'node:assert/strict';

export const limits = {search: 300, home: 800, category: 800, filter: 800, product: 800, quote: 1000, order: 1000};
export const round = (n: number) => Number(n.toFixed(2));

export type Sample = {
  route: string; planKey?: string; ms: number; status: number; statements: number; reads: number; transactions: number;
  peak: number; waits: number[]; errors: string[]; bytes: number; bodyBytes: number;
};

function percentile(values: number[], p: number) {
  assert.ok(values.length);
  return [...values].sort((a, b) => a - b)[Math.ceil(p * values.length) - 1];
}

export function withinBudget(samples: Sample[], limit: number) {
  return samples.length > 0 && samples.every(s =>
    s.status >= 200 && s.status < 300 && !s.errors.length && s.peak <= 5
  ) && percentile(samples.map(s => s.ms), .95) <= limit;
}

export function traffic(starts: number[], end: number) {
  assert.ok(starts.length > 0);
  for (let i = 5; i < starts.length; i++) assert.ok(starts[i] - starts[i - 5] >= 1000);
  // Include the final one-second dispatch window when calculating sustained throughput.
  const elapsed = Math.max(end, starts.at(-1)! + 1000) - starts[0];
  return {n: starts.length, ms: round(elapsed), rps: round(starts.length / (elapsed / 1000))};
}

export function summary(samples: Sample[]) {
  const times = samples.map(s => s.ms);
  const waits = samples.flatMap(s => s.waits);
  const range = (key: 'statements' | 'reads' | 'transactions') => {
    const values = samples.map(s => s[key]);
    return [Math.min(...values), Math.max(...values)];
  };
  return {
    n: samples.length, p50: round(percentile(times, .5)), p95: round(percentile(times, .95)),
    max: round(Math.max(...times)), statements: range('statements'), reads: range('reads'), tx: range('transactions'),
    peak: Math.max(...samples.map(s => s.peak)), waitP95: waits.length ? round(percentile(waits, .95)) : 0,
    maxWait: round(Math.max(...waits, 0)), dbBytes: Math.ceil(samples.reduce((n, s) => n + s.bytes, 0) / samples.length),
    bodyBytes: Math.ceil(samples.reduce((n, s) => n + s.bodyBytes, 0) / samples.length),
    errors: samples.flatMap(s => s.errors), unexpected: samples.filter(s => s.status < 200 || s.status >= 300).length
  };
}

// Resolve this listing's live count even when other headings are present on the page.
export function listingHeading(html: string) {
  const section = /<section\b[^>]*class="listing-results\b[^"]*"[^>]*aria-labelledby="([^"]+)"[^>]*>\s*<h2\b[^>]*id="([^"]+)"[^>]*>([^<]+)</.exec(html);
  return section && section[1] === section[2] ? section[3] : undefined;
}
