import {afterEach, describe, expect, it, vi} from 'vitest';
import {checkoutWaitMs, withCheckoutDeadline} from '@/lib/checkout-deadline';

afterEach(() => { vi.restoreAllMocks(); });

describe('checkout request lifetime', () => {
  it('ignores a late result even if the transport ignores cancellation', async () => {
    const timer = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timer.signal);
    const tab = new AbortController();
    const late = Promise.withResolvers<string>();
    const apply = vi.fn();
    const pending = withCheckoutDeadline(tab.signal, () => late.promise).then(apply);
    expect(timeout).toHaveBeenCalledWith(checkoutWaitMs);
    timer.abort(new DOMException('Deadline', 'TimeoutError'));
    await expect(pending).rejects.toMatchObject({name: 'TimeoutError'});
    await withCheckoutDeadline(tab.signal, async () => 'current').then(apply);
    late.resolve('obsolete');
    await late.promise;
    expect(apply.mock.calls).toEqual([['current']]);
    expect(tab.signal.aborted).toBe(false);
  });

  it('aborts a pending read on account change and never starts work for an old owner', async () => {
    const tab = new AbortController();
    const request = vi.fn(() => new Promise<never>(() => {}));
    const pending = withCheckoutDeadline(tab.signal, request);
    tab.abort();
    await expect(pending).rejects.toMatchObject({name: 'AbortError'});
    await expect(withCheckoutDeadline(tab.signal, request)).rejects.toMatchObject({name: 'AbortError'});
    expect(request).toHaveBeenCalledTimes(1);
  });
});
