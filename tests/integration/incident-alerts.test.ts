import {describe, expect, it} from 'vitest';
import {incidentMonitor, probeReady, probes} from '../../scripts/operations/alerts';

const preview = {environment: 'preview', release: 'a'.repeat(40)} as const;
const production = {environment: 'production', release: 'b'.repeat(40)} as const;

describe('operator alerts in isolated memory', () => {
  it.each(['APP_UNAVAILABLE', 'READINESS_FAILED'] as const)('counts distinct consecutive checks for %s', code => {
    const observe = incidentMonitor(preview);
    const interval = code === 'APP_UNAVAILABLE' ? 300_000 : 1_800_000;
    expect(probes[code].interval).toBe(interval);
    const check = (n: number, failed = true) => observe({...preview, code, at: n * interval, failed});
    expect(check(1)).toBeNull();
    expect(check(2)).toBeNull();
    expect(check(3, false)).toBeNull();
    expect(check(4)).toBeNull();
    expect(check(6)).toBeNull(); // missed slot breaks a streak
    expect(check(6.5)).toBeNull(); // retry of the same slot
    expect(check(5)).toBeNull(); // late delivery
    expect(check(7)).toBeNull();
    expect(check(8)).toEqual({...preview, channel: 'preview-test', code, route: probes[code].path, transition: 'open'});
    expect(check(9)).toBeNull();
    expect(check(10, false)).toBeNull();
    expect(check(11)).toBeNull();
    expect(check(12, false)).toBeNull();
    expect(check(13, false)?.transition).toBe('recovered');
    expect(check(14, false)).toBeNull();
    expect(check(15)).toBeNull();
    expect(check(16)).toBeNull();
    expect(check(17)?.transition).toBe('open');
  });

  it('rejects redirects, stale or malformed responses and unexpected fields', () => {
    const ready = {status: 'ok', database: 'ready'};
    expect(probeReady('APP_UNAVAILABLE', 200, 'no-store', {status: 'ok'})).toBe(true);
    expect(probeReady('READINESS_FAILED', 200, 'private, no-store', ready)).toBe(true);
    expect(probeReady('READINESS_FAILED', 200, 'no-store', {status: 'ok'})).toBe(false);
    expect(probeReady('READINESS_FAILED', 200, 'public', ready)).toBe(false);
    expect(probeReady('READINESS_FAILED', 200, 'no-store', {...ready, recipient: 'marker'})).toBe(false);
    for (const status of [302, 403, 429, 503]) expect(probeReady('READINESS_FAILED', status, 'no-store', ready)).toBe(false);
  });

  it('keeps independent availability working during missing and duplicated diagnostics', () => {
    const observe = incidentMonitor(preview);
    const probe = (slot: number, failed: boolean) => observe({...preview, code: 'APP_UNAVAILABLE',
      at: slot * probes.APP_UNAVAILABLE.interval, failed});
    expect(probe(1, true)).toBeNull();
    expect(probe(2, true)).toBeNull();
    expect(probe(3, true)?.transition).toBe('open');
    const fault = {...preview, code: 'CHECKOUT_REGRESSION', failed: true, at: 1};
    const client = observe({...fault, exception: new Error('private-browser-marker'), location: '/checkout?private'});
    const server = observe({...fault, at: 2, cause: new Error('private-server-marker'), cookies: ['private']});
    expect(client).toEqual({...preview, channel: 'preview-test', code: fault.code, route: '/api/checkout', transition: 'open'});
    expect(server).toBeNull();
    expect(probe(4, false)).toBeNull();
    expect(probe(5, false)?.transition).toBe('recovered');
    expect(observe({...fault, at: 3})).toBeNull();
    expect(observe({...fault, at: 4, failed: false})?.transition).toBe('recovered');
  });

  it.each([['AUTH_REGRESSION', '/api/auth/[...all]'], ['CHECKOUT_REGRESSION', '/api/checkout'], ['BACKUP_FAILED', null]])(
    'routes one qualified %s and one recovery without sensitive context', (code, route) => {
      const observe = incidentMonitor(preview);
      const marker = 'synthetic-marker';
      const context = {email: marker, phone: marker, address: marker, orderId: marker, idempotencyKey: marker,
        headers: {cookie: marker, authorization: marker}, query: {code: marker}, otp: marker, requestId: marker,
        exception: new Error(marker, {cause: {sql: marker}}), breadcrumbs: [marker], route: '/untrusted/' + marker};
      const fault = {...preview, ...context, at: 1, code, failed: true};
      for (const override of [production, {environment: 'production'}, {release: production.release},
        {code: 'VALIDATION'}, {code: 'QUEUED'}, {code: 'STOCK_CHANGED'}, {code: marker}, {at: -1}]) {
        expect(observe({...fault, ...override})).toBeNull();
      }
      const notice = observe(fault);
      expect(notice).toEqual({...preview, channel: 'preview-test', code, route, transition: 'open'});
      expect(JSON.stringify(notice)).not.toContain(marker);
      expect(observe({...fault, at: 2, source: 'second observer'})).toBeNull();
      expect(observe({...fault, at: 3, failed: false})?.transition).toBe('recovered');
      expect(observe({...fault, at: 4, failed: false})).toBeNull();
      const live = incidentMonitor(production);
      expect(live(fault)).toBeNull();
      expect(live({...fault, ...production})?.channel).toBe('production-operator');
    });
});
