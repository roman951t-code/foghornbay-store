import {z} from 'zod';

export const meters = {
  netlifyCredits: 'Netlify team credits',
  neonCompute: 'Neon compute (CU-hours)',
  neonTransfer: 'Neon transfer (GB)',
  neonStorage: 'Neon storage (GB)',
  resendDaily: 'Resend daily email',
  resendMonthly: 'Resend monthly email'
} as const;
export type Meter = keyof typeof meters;
export const names = Object.keys(meters) as Meter[];
const amount = z.number().nonnegative();
const ceiling = z.number().positive();
const point = z.strictObject({used: amount, limit: ceiling, at: z.iso.datetime()});
const reading = point.extend({previous: point.optional()});
export const snapshot = z.partialRecord(z.enum(names), reading);
export type Snapshot = z.infer<typeof snapshot>;

// Keep just one comparison for manual Netlify readings, without a history of requests.
export function recordReading(samples: Snapshot, name: Meter, current: z.infer<typeof point>) {
  const last = samples[name];
  const compare = name === 'netlifyCredits';
  samples[name] = compare && last
    ? {...current, previous: {used:last.used, limit:last.limit, at:last.at}}
    : current;
}

export function quotaReport(samples: Snapshot, now: Date) {
  const rows = names.map(name => {
    const value = samples[name];
    const date = value && new Date(value.at);
    const age = date && now.getTime() - date.getTime();
    const expired = age === undefined || age < 0 || age >= 86_400_000 ||
      (name === 'resendDaily' && value?.at.slice(0, 10) !== now.toISOString().slice(0, 10));
    if (!value || expired) {
      return {level: 1, spike: false, text: (value ? 'STALE ' : 'UNKNOWN ') + meters[name]};
    }
    const fraction = value.used / value.limit;
    const last = value.previous;
    const interval = last ? Date.parse(value.at) - Date.parse(last.at) : 0;
    const spike = !!last && last.limit === value.limit && interval > 0 && interval <= 3_600_000 &&
      value.used - last.used >= value.limit * 0.05;
    const level = fraction >= 0.9 ? 3 : fraction >= 0.7 || spike ? 2 : 0;
    const label = ['OK', '', 'WARNING', 'CRITICAL'][level];
    return {level, spike, text: label + ' ' + meters[name] + ' ' + Math.floor(fraction * 1000) / 10 + '% (' +
      value.used + '/' + value.limit + ')' + (spike ? ' · Rapid increase since last reading' : '')};
  });
  return {rows, exit: Math.max(...rows.map(row => row.level))};
}

async function get(url: string, token: string, send: typeof fetch) {
  const response = await send(url, {method: 'GET', redirect: 'error', cache: 'no-store',
    signal: AbortSignal.timeout(10_000), headers: {Authorization: 'Bearer ' + token, Accept: 'application/json'}});
  if (!response.ok) throw new Error('Usage unavailable');
  return response.json();
}

const project = z.object({id: z.string(), compute_time_seconds: amount, data_transfer_bytes: amount,
  consumption_period_start: z.iso.datetime({offset: true}), consumption_period_end: z.iso.datetime({offset: true})});
const email = z.object({used: amount, limit: ceiling, resets_at: z.iso.datetime({offset: true})});

// The operator explicitly opts in. Failed reads invalidate those meters for this poll.
// Never return credentials, provider errors, identifiers or the raw response.
export async function liveReadings(local: Snapshot, env: Readonly<Record<string, string | undefined>>, now: Date, send = fetch) {
  const result = {...local};
  const at = now.toISOString();
  const {QUOTA_NEON_TOKEN: neon, QUOTA_NEON_PROJECT: id, QUOTA_RESEND_TOKEN: resend} = env;
  if (neon || id) {
    delete result.neonCompute;
    delete result.neonTransfer;
    if (neon && id && /^[a-z0-9-]+$/.test(id)) {
      try {
        const data = await get('https://console.neon.tech/api/v2/projects/' + id, neon, send);
        const usage = project.parse(data?.project);
        const compute = ceiling.parse(Number(env.QUOTA_NEON_CU_HOURS ?? 100));
        const transfer = ceiling.parse(Number(env.QUOTA_NEON_TRANSFER_GB ?? 5));
        if (usage.id === id && Date.parse(usage.consumption_period_start) <= now.getTime() &&
          Date.parse(usage.consumption_period_end) > now.getTime()) {
          result.neonCompute = {used: usage.compute_time_seconds / 3600, limit: compute, at};
          result.neonTransfer = {used: usage.data_transfer_bytes / 1e9, limit: transfer, at};
        }
      } catch { /* Keep both readings unknown. */ }
    }
  }
  if (resend) {
    delete result.resendDaily;
    delete result.resendMonthly;
    try {
      const data = await get('https://api.resend.com/usage', resend, send);
      for (const [period, key] of [['daily', 'resendDaily'], ['monthly', 'resendMonthly']] as const) {
        const parsed = email.safeParse(data?.emails?.[period]);
        if (parsed.success && Date.parse(parsed.data.resets_at) > now.getTime()) {
          const {used, limit} = parsed.data;
          result[key] = {used, limit, at};
        }
      }
    } catch { /* A missing reading must remain visible in the report. */ }
  }
  return result;
}
