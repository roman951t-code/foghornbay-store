// Per request, including response parsing. Giving up on a response never cancels a purchase.
export const checkoutWaitMs = 12_000;

export async function withCheckoutDeadline<T>(lifetime: AbortSignal, request: (signal: AbortSignal) => Promise<T>) {
  lifetime.throwIfAborted();
  const deadline = AbortSignal.timeout(checkoutWaitMs);
  const signal = AbortSignal.any([lifetime, deadline]);
  // Server actions and some transports may finish even after an abort.
  const interrupted = Promise.withResolvers<never>();
  const stop = () => interrupted.reject(signal.reason);
  signal.addEventListener('abort', stop, {once: true});
  try {
    const result = await Promise.race([request(signal), interrupted.promise]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
