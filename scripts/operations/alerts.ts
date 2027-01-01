import {z} from 'zod';

// Operator-side policy. No store dependency, credentials, scheduler or delivery transport.
export const probes = {
  APP_UNAVAILABLE: {path: '/api/live', interval: 5 * 60_000},
  READINESS_FAILED: {path: '/api/health', interval: 30 * 60_000}
} as const;
const routes = {
  APP_UNAVAILABLE: probes.APP_UNAVAILABLE.path,
  READINESS_FAILED: probes.READINESS_FAILED.path,
  AUTH_REGRESSION: '/api/auth/[...all]',
  CHECKOUT_REGRESSION: '/api/checkout',
  BACKUP_FAILED: null
} as const;

const candidate = z.object({
  environment: z.enum(['preview', 'production']),
  release: z.string().regex(/^[0-9a-f]{40}$/)
});
const sample = candidate.extend({
  code: z.enum(['APP_UNAVAILABLE', 'READINESS_FAILED', 'AUTH_REGRESSION', 'CHECKOUT_REGRESSION', 'BACKUP_FAILED']),
  at: z.number().int().nonnegative(),
  failed: z.boolean()
});
type Code = z.infer<typeof sample>['code'];
type State = {slot: number; count: number; open: boolean};
const documents = {
  APP_UNAVAILABLE: z.strictObject({status: z.literal('ok')}),
  READINESS_FAILED: z.strictObject({status: z.literal('ok'), database: z.literal('ready')})
};

export function probeReady(code: keyof typeof probes, status: number, cacheControl: string, body: unknown) {
  return status === 200 && cacheControl.toLowerCase().split(',').some(item => item.trim() === 'no-store') &&
    documents[code].safeParse(body).success;
}

// One instance models one monitor for an immutable release. A hosted adapter must persist
// its state across polls. Only qualified regressions or confirmed repairs enter here.
export function incidentMonitor(target: z.input<typeof candidate>) {
  const {environment, release} = candidate.parse(target);
  const states = new Map<Code, State>();
  return (input: unknown) => {
    const result = sample.safeParse(input);
    if (!result.success || result.data.environment !== environment || result.data.release !== release) return null;
    const {at, code, failed} = result.data;
    const probe = code === 'APP_UNAVAILABLE' || code === 'READINESS_FAILED' ? probes[code] : null;
    const slot = probe ? Math.floor(at / probe.interval) : at;
    const prior = states.get(code);
    if (prior && slot <= prior.slot) return null;
    const open = prior?.open ?? false;
    const streak = prior && slot === prior.slot + 1 ? prior.count : 0;
    const count = open === failed ? 0 : streak + 1;
    const threshold = probe ? (failed ? 3 : 2) : 1;
    const notify = count >= threshold;
    states.set(code, {slot, count: notify ? 0 : count, open: notify ? failed : open});
    if (!notify) return null;

    // Rebuild from known constants. Never forward an event or exception.
    return {
      channel: environment === 'preview' ? 'preview-test' : 'production-operator',
      environment, release, route: routes[code], code, transition: failed ? 'open' : 'recovered'
    } as const;
  };
}
