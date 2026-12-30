import {afterEach, expect, it, vi} from 'vitest';

const transaction = vi.fn();
const getDatabase = vi.fn(() => ({$transaction: transaction}));
vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({getDatabase}));
vi.mock('@/server/limits/store', () => ({checkLimit: vi.fn(async () => null)}));
const {GET: health} = await import('@/app/api/health/route');
const {GET: live} = await import('@/app/api/live/route');

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('serves liveness independently of admission, sign-in, telemetry and the database', async () => {
  const response = live();
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({status: 'ok'});
  expect(getDatabase).not.toHaveBeenCalled();
});

async function expectUnavailable(response: Response) {
  expect(response.status).toBe(503);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('retry-after')).toBe('5');
  expect(await response.json()).toEqual({status: 'unavailable'});
}

it('masks connection and final read failures and releases its timer', async () => {
  vi.useFakeTimers();
  const cause = new Error('Synthetic connection details', {cause: {contact: 'synthetic@example.test'}});
  transaction.mockRejectedValueOnce(cause);
  await expectUnavailable(await health());
  transaction.mockImplementationOnce(run => run({$executeRaw: vi.fn(), $queryRaw: vi.fn().mockRejectedValue(cause)}));
  await expectUnavailable(await health());
  expect(vi.getTimerCount()).toBe(0);
});

it('returns within 4500 ms even if the driver hangs and rejects after the response', async () => {
  vi.useFakeTimers();
  const blocked = Promise.withResolvers<void>();
  transaction.mockReturnValueOnce(blocked.promise);
  const response = health();
  await vi.advanceTimersByTimeAsync(4500);
  await expectUnavailable(await response);
  blocked.reject(new Error('Late failure'));
  transaction.mockResolvedValueOnce(null);
  expect((await health()).status).toBe(200);
  expect(vi.getTimerCount()).toBe(0);
});
