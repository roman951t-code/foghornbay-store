// Public auth contracts. Never include cookies, credentials or provider tokens here.
export type StoreSession =
  | {status: 'authenticated'; user: {id: string; name: string}; expiresAt: string}
  | {status: 'guest' | 'unavailable'};

export type AccountSessionList = {
  owner: string;
  sessions: Array<{id: string; current: boolean; browser: string | null; platform: string | null; started: string; expires: string}>;
};

export type AuthFeatures = {google: boolean; hosted: boolean; localEmail: boolean};
export const codeLifetimeSeconds = 300;
export const resendDelaySeconds = 30;

export function localCodeFromResponse(response: unknown) {
  const otp = response && typeof response === 'object' && 'devOtp' in response ? response.devOtp : null;
  return typeof otp === 'string' && /^\d{6}$/.test(otp) ? otp : '';
}

export function sessionFromResponse(value: unknown): StoreSession {
  if (value === null) return {status: 'guest'};
  if (typeof value !== 'object' || !value) throw new Error('Invalid session response.');
  const {user, session} = value as {user?: {id?: unknown; name?: unknown}; session?: {expiresAt?: unknown}};
  const expiry = session?.expiresAt instanceof Date ? session.expiresAt.toISOString() : session?.expiresAt;
  if (typeof user?.id !== 'string' || typeof user.name !== 'string' || typeof expiry !== 'string' || !Number.isFinite(Date.parse(expiry))) {
    throw new Error('Invalid session response.');
  }
  return {status: 'authenticated', user: {id: user.id, name: user.name}, expiresAt: expiry};
}

export class AuthRequestError extends Error {
  constructor(public code: string, public retryAfter = 0) { super(code); }
}

export async function authRequest(path: string, locale: string, body?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch('/api/auth' + path, {
      method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
      headers: {'content-type': 'application/json', 'x-store-locale': locale},
      body: body ? JSON.stringify(body) : undefined, signal: signal ?? AbortSignal.timeout(20_000)
    });
  } catch { throw new AuthRequestError('NETWORK'); }
  const data = await response.json().catch(() => undefined);
  if (!response.ok) {
    const delay = Number(response.headers.get('x-retry-after') ?? response.headers.get('retry-after'));
    throw new AuthRequestError(response.status === 429 ? 'RATE_LIMITED' : data?.code ?? 'UNAVAILABLE',
      response.status === 429 ? Math.max(1, Math.min(31 * 86400, Number.isFinite(delay) && delay > 0 ? Math.ceil(delay) : 60)) : 0);
  }
  if (data === undefined) throw new AuthRequestError('UNAVAILABLE');
  return data;
}

export async function requestDemoPhoneCode(locale: string, destination: string) {
  const data = await authRequest('/demo/request-code', locale, {channel: 'phone', destination});
  const code = data && typeof data === 'object' && 'demoCode' in data ? data.demoCode : null;
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new AuthRequestError('UNAVAILABLE');
  return code;
}

export async function confirmDemoPhone(locale: string, destination: string, code: string, name?: string) {
  const data = await authRequest('/demo/confirm-code', locale, {channel: 'phone', destination, code, name});
  if (data && typeof data === 'object' && 'requiresEmail' in data && data.requiresEmail === true) return 'requiresEmail';
  if (!data || typeof data !== 'object' || !('status' in data) || data.status !== true) throw new AuthRequestError('UNAVAILABLE');
}

const errorLabels = {
  RATE_LIMITED: 'rateLimited', NETWORK: 'network', EMAIL_NOT_VERIFIED: 'emailNotVerified',
  INVALID_EMAIL_OR_PASSWORD: 'credentials', INVALID_PASSWORD: 'credentials', USER_NOT_FOUND: 'credentials',
  USER_ALREADY_EXISTS: 'existingAccount', USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: 'existingAccount',
  INVALID_OTP: 'invalidCode', OTP_NOT_FOUND: 'invalidCode', OTP_EXPIRED: 'expired', TOO_MANY_ATTEMPTS: 'attempts',
  INVALID_PHONE_NUMBER: 'phone', INVALID_EMAIL: 'email', PASSWORD_TOO_SHORT: 'password', PASSWORD_TOO_LONG: 'password'
} as const;

export function authErrorKey(error: unknown) {
  if (!(error instanceof AuthRequestError) || typeof error.code !== 'string' || !Object.hasOwn(errorLabels, error.code)) return 'unavailable';
  return errorLabels[error.code as keyof typeof errorLabels];
}

export function authReturnUrls(href: string) {
  const page = new URL(href);
  const callbackURL = page.pathname + page.search + page.hash;
  page.searchParams.set('authError', '1');
  return {callbackURL, errorCallbackURL: page.pathname + page.search + page.hash};
}

export function googleErrorReturn(href: string) {
  const page = new URL(href);
  if (page.searchParams.get('authError') !== '1') return null;
  const cancelled = page.searchParams.get('error') === 'access_denied';
  for (const key of ['authError', 'error', 'error_description']) page.searchParams.delete(key);
  return {path: page.pathname + page.search + page.hash, cancelled};
}

export function googleSignInDestination(response: unknown) {
  const url = response && typeof response === 'object' && 'url' in response ? response.url : null;
  if (typeof url !== 'string' || !url.startsWith('https://accounts.google.com/')) {
    throw new AuthRequestError('UNAVAILABLE');
  }
  return url;
}
