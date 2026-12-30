import {describe, expect, it, vi} from 'vitest';
import {liveReadings, names, quotaReport, recordReading, snapshot, type Snapshot} from '../../scripts/operations/quotas';

const now = new Date('2026-12-25T12:00:00Z');
const at = now.toISOString();
const end = '2027-01-01T00:00:00Z';
const env = {QUOTA_NEON_PROJECT: 'test-project', QUOTA_NEON_TOKEN: 'neon-fixture', QUOTA_RESEND_TOKEN: 'resend-fixture'};
const local = snapshot.parse(Object.fromEntries(names.map(name => [name, {used: 1, limit: 100, at}])));

describe('operator quota checks', () => {
  it.each([[69.99, 0], [70, 2], [89.99, 2], [90, 3], [110, 3]])('reports the most urgent level at %s percent', (used, expected) => {
    for (const name of names) {
      expect(quotaReport({...local, [name]: {used, limit: 100, at}}, now).exit).toBe(expected);
    }
  });

  it('reports missing, stale, future and previous-day readings without treating them as zero', () => {
    expect(quotaReport({}, now).rows.every(row => row.text.startsWith('UNKNOWN'))).toBe(true);
    for (const date of ['2026-12-24T12:00:00Z', '2026-12-26T00:00:00Z']) {
      expect(quotaReport({...local, netlifyCredits: {used: 0, limit: 300, at: date}}, now).exit).toBe(1);
    }
    expect(quotaReport({...local, resendDaily: {used: 0, limit: 100, at: '2026-12-24T23:59:00Z'}}, now).exit).toBe(1);
    for (const invalid of [{limit: 0}, {used: -1}, {used: null}, {at: 'unknown'}, {key: 'unexpected'}]) {
      expect(snapshot.safeParse({netlifyCredits: {...local.netlifyCredits, ...invalid}}).success).toBe(false);
    }
  });

  it.each(['netlifyCredits'] as const)('warns on rapid %s usage without carrying over resets', name => {
    const readings = structuredClone(local);
    const sample = (used:number, limit:number, minutes:number) => {
      const when = new Date(now.getTime() + minutes * 60000);
      recordReading(readings,name,{used,limit,at:when.toISOString()});
      return quotaReport(snapshot.parse(readings),when);
    };
    expect(sample(6,100,60).exit).toBe(2);
    expect(sample(2,100,61).exit).toBe(0);
    expect(sample(12,200,62).exit).toBe(0);
    expect(sample(36,200,123).exit).toBe(0);
    const high = sample(190,200,126);
    expect(high.exit).toBe(3);
    expect(high.rows.some(row=>row.text.includes('Rapid increase'))).toBe(true);
  });

  it('reads only the expected provider endpoints, converts units and keeps dashboard-only metrics', async () => {
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({project: {id: env.QUOTA_NEON_PROJECT, compute_time_seconds: 252000,
        data_transfer_bytes: 4500000000, consumption_period_start: '2026-12-01T00:00:00Z', consumption_period_end: end}}))
      .mockResolvedValueOnce(Response.json({emails: {daily: {used: 35, limit: 50, resets_at: end},
        monthly: {used: 900, limit: 1000, resets_at: end}}}));
    const result = await liveReadings(local, env, now, send);
    expect(send.mock.calls.map(([url]) => url)).toEqual(['https://console.neon.tech/api/v2/projects/test-project',
      'https://api.resend.com/usage']);
    for (const [, options] of send.mock.calls) expect(options).toMatchObject({method: 'GET', redirect: 'error', cache: 'no-store'});
    expect(result).toMatchObject({neonCompute: {used: 70}, neonTransfer: {used: 4.5},
      netlifyCredits: local.netlifyCredits, neonStorage: local.neonStorage});
    expect(quotaReport(result, now).rows.map(row => row.level)).toEqual([0, 2, 3, 0, 2, 3]);
    expect(JSON.stringify(result)).not.toContain('fixture');
  });

  it('isolates failures and never echoes provider errors or falls back to old green numbers', async () => {
    const send = vi.fn<typeof fetch>().mockRejectedValueOnce(Error('private-provider-error'))
      .mockResolvedValueOnce(Response.json({emails: {daily: {used: 2, limit: 3, resets_at: at},
        monthly: {used: 1000, limit: 1000, resets_at: end}}}));
    const result: Snapshot = await liveReadings(local, env, now, send);
    expect(quotaReport(result, now).rows.map(row => row.level)).toEqual([0, 1, 1, 0, 1, 3]);
    expect(JSON.stringify(result)).not.toContain('private-provider-error');
    expect(await liveReadings(local, {}, now, send)).toEqual(local);
    await liveReadings(local, {...env, QUOTA_NEON_PROJECT: '../other', QUOTA_RESEND_TOKEN: ''}, now, send);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
