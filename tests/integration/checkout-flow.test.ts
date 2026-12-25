import {afterEach, describe, expect, it, vi} from 'vitest';
import {checkoutStep, checkoutRequest, CheckoutError, sameQuote, prepareAttempt} from '@/lib/checkout-flow';
import {readCheckout, type Fields} from '@/lib/checkout-session';

const fields: Fields = {given: 'Demo', family: 'Shopper', middle: '', email: 'demo@example.test', phone: '',
  countryCode: 'UA', city: 'City', addressLine1: 'Street 1', addressLine2: '', postalCode: '', region: '', terms: true, privacy: true};
const reference = {id: 'b8744c06-a76c-456e-85a3-592820018262', revision: '2'};
const quote = {...reference, carrier: 'nova-poshta' as const, address: {countryCode: 'UA', city: 'City', addressLine1: 'Street 1'}, couponCode: 'DEMO'};
const body = {quoteId: reference.id, quoteRevision: reference.revision, recipientName: 'Demo Shopper', contactEmail: fields.email};
const attempt = {key: 'retry', body};

afterEach(() => vi.unstubAllGlobals());

describe('quote review and placement', () => {
  it('prioritizes the original pending order over editing or an absent quote', () => {
    expect(checkoutStep(fields, null, '', false, attempt)).toBe('retry');
    expect(checkoutStep(fields, null, '', false, null)).toBe('refresh');
    expect(checkoutStep(fields, quote, '', false, null)).toBe('blocked');
  });

  it('reviews a new coupon or changed address and accepts only the same revision', () => {
    expect(checkoutStep(fields, quote, ' demo ', true, null)).toBe('place');
    expect(checkoutStep(fields, quote, '', true, null)).toBe('review');
    expect(checkoutStep({...fields, city: 'New'}, quote, 'demo', true, null)).toBe('review');
    expect(sameQuote(quote, reference)).toBe(true);
    expect(sameQuote(undefined, reference)).toBe(false);
    expect(sameQuote({...quote, id: 'new'}, reference)).toBe(false);
    expect(sameQuote({...quote, revision: '3'}, reference)).toBe(false);
  });

  it('reviews a changed carrier without requiring a new profile save', () => {
    const changed = {...fields, carrier: 'meest' as const};
    expect(checkoutStep(changed, quote, 'DEMO', true, null)).toBe('review');
    expect(checkoutStep({...changed, terms: false}, {...quote, carrier: 'meest'}, 'DEMO', true, null)).toBe('consent');
    expect(checkoutStep(changed, {...quote, carrier: 'meest'}, 'DEMO', true, null)).toBe('place');
  });

  it('requires both acknowledgements and durable storage before placement', () => {
    for (const changed of [{privacy: false}, {terms: false}]) {
      expect(checkoutStep({...fields, ...changed}, quote, 'DEMO', true, null)).toBe('consent');
    }
    const memory = new Map<string, string>();
    expect(prepareAttempt('owner', fields, body)).toBeNull();
    vi.stubGlobal('sessionStorage', {setItem: memory.set.bind(memory), getItem: memory.get.bind(memory)});
    const saved = prepareAttempt('owner', {...fields, carrier: 'ukrposhta'}, body);
    expect(readCheckout('owner')?.fields.carrier).toBe('ukrposhta');
    expect(saved?.key).toBeTruthy();
    expect(readCheckout('other')).toBeNull();
    expect(readCheckout('owner')?.pending).toEqual(saved);
    expect(readCheckout('owner')?.pending?.body).toEqual(body);
  });

  it.each([[409, null, false], [403, 'not-placed', false], [429, null, false], [503, null, false], [409, 'not-placed', true]] as const)(
    'releases only a marked conflict, status %d and outcome %s', async (status, outcome, release) => {
      const headers = outcome ? {'X-Checkout-Outcome': outcome} : undefined;
      const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({code: 'CART_CHANGED', message: 'Changed'}, {status, headers}));
      vi.stubGlobal('fetch', fetch);
      const signal = new AbortController().signal;
      const submit = () => checkoutRequest(signal, 'owner', 'en', '/api/checkout', body, attempt.key);
      await expect(submit()).rejects.toBeInstanceOf(CheckoutError);
      await expect(submit()).rejects.toMatchObject({notPlaced: release, status});
      const init = fetch.mock.calls.map(([, options]) => [options?.headers, options?.body]);
      expect(init[0]).toEqual(init[1]);
      expect(init[0][0]).toMatchObject({'Idempotency-Key': attempt.key, 'X-Checkout-User': 'owner'});
    });

  it('keeps the original attempt after a plain-text edge refusal', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('Rate limited', {status: 429}));
    vi.stubGlobal('fetch', fetch);
    await expect(checkoutRequest(new AbortController().signal, 'owner', 'en', '/api/checkout', body, attempt.key))
      .rejects.toMatchObject({status: 429, code: 'RATE_LIMITED', notPlaced: false});
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1]?.headers).toMatchObject({'Idempotency-Key': attempt.key});
  });

  it('rejects a late quote when the active shopper changes', async () => {
    const owner = new AbortController();
    const late = Promise.withResolvers<Response>();
    vi.stubGlobal('fetch', () => late.promise);
    const pending = checkoutRequest(owner.signal, 'first', 'uk', '/api/checkout/quote', {kind: 'review', locale: 'uk'});
    owner.abort();
    late.resolve(Response.json(quote));
    await expect(pending).rejects.toMatchObject({name: 'AbortError'});
  });
});
