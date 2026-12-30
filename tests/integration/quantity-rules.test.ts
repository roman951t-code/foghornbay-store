import {afterEach, expect, it, vi} from 'vitest';

vi.mock('server-only', () => ({}));
const {quantityRules} = await import('@/server/pricing/quantity-offer');

afterEach(() => vi.unstubAllEnvs());

it('applies both SKU choices in production and refreshes inherited prices on the next read', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  const ids = ['silver', 'black', 'blue', 'red'];
  const query = vi.fn().mockResolvedValueOnce([
    {id: 'silver', enabled: true}, {id: 'blue', enabled: false}
  ]).mockResolvedValueOnce([]);
  const tx = {$queryRaw: query};

  const first = await quantityRules(tx, ids);
  expect(first('silver', 'rill-podcast')).toBe(true);
  expect(first('black', 'rill-podcast')).toBe(false);
  expect(first('blue', 'vector-mini')).toBe(false);
  expect(first('red', 'vector-mini')).toBe(true);
  expect(query).toHaveBeenCalledTimes(1);

  const reset = await quantityRules(tx, ids);
  expect(reset('silver', 'rill-podcast')).toBe(false);
  expect(reset('blue', 'vector-mini')).toBe(true);
  expect(query).toHaveBeenCalledTimes(2);
});

it('skips empty batches and propagates a failed read instead of silently pricing from defaults', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  const tx = {$queryRaw: vi.fn().mockRejectedValue(new Error('Unavailable'))};
  await quantityRules(tx, []);
  expect(tx.$queryRaw).not.toHaveBeenCalled();
  await expect(quantityRules(tx, ['blue'])).rejects.toThrow('Unavailable');
});
