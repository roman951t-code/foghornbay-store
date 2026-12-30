import {afterEach, describe, expect, it, vi} from 'vitest';
import {identityMethod, requestChallenge, verifyChallenge, type AuthMode, type Challenge} from '@/lib/identity-flow';

const local = {hosted: false, google: false, localEmail: true};
const hosted = {...local, hosted: true};
const destination = 'reader@example.test';
const code = '012345';

function transport(data: object = {devOtp: code}) {
  const calls: {path: string; body: object}[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    calls.push({path, body: JSON.parse(String(init.body))});
    return Response.json(data);
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('identity method transitions', () => {
  it.each([
    ['signin', 'phone', false, false], ['register', 'phoneRegister', true, true],
    ['emailCode', 'phone', false, true], ['recover', 'phone', false, false],
    ['verifyEmail', 'phone', false, false], ['phone', 'signin', false, true],
    ['phoneRegister', 'register', true, true]
  ] as const)('keeps method switching and consent in sync for %s', (mode: AuthMode, alternative, registration, consent) => {
    expect(identityMethod(mode)).toMatchObject({alternative, registration, needsConsent: consent});
  });

  it.each([
    ['email', 'send-verification-otp', 'sign-in', '/sign-in/email-otp'],
    ['verify', 'send-verification-otp', 'email-verification', '/email-otp/verify-email'],
    ['reset', 'request-password-reset', undefined, '/email-otp/reset-password']
  ] as const)('routes %s to the same challenge on resend', async (kind, endpoint, type, confirmation) => {
    const calls = transport();
    expect(await requestChallenge(kind, destination, 'uk', local)).toBe(code);
    expect(await requestChallenge(kind, destination, 'uk', hosted)).toBe('');
    expect(calls[0]).toEqual({path: '/api/auth/email-otp/' + endpoint, body: {email: destination, type}});
    expect(calls[1]).toEqual(calls[0]);
    await verifyChallenge({kind, destination, expiresAt: 1000}, code, 'changed', 'uk', false);
    expect(calls[2]).toEqual({path: '/api/auth' + confirmation, body: {email: destination, otp: code,
      ...(kind === 'reset' && {password: 'changed'})}});
  });

  it('keeps the mailbox step separate from the hosted phone code', async () => {
    const phone: Challenge = {kind: 'phone', destination: '+12025550123', expiresAt: 1000};
    transport({requiresEmail: true});
    expect(await verifyChallenge(phone, code, '', 'uk', true)).toBe('requiresEmail');
    const calls = transport({status: true});
    expect(await requestChallenge('demoMailbox', phone.destination, 'uk', hosted)).toBe('');
    await verifyChallenge({...phone, kind: 'demoMailbox'}, code, '', 'uk', true);
    expect(calls.map(c => c.path)).toEqual(['/api/auth/demo/resend-email', '/api/auth/demo/confirm-email']);
  });

  it('uses the demo phone adapter only for hosted phone requests', async () => {
    const phone: Challenge = {kind: 'phone', destination: '+12025550123', name: 'Reader', expiresAt: 1000};
    const calls = transport({status: true, demoCode: code});
    expect(await requestChallenge('phone', phone.destination, 'en', hosted)).toBe(code);
    await verifyChallenge(phone, code, '', 'en', true);
    expect(calls.map(c => c.path)).toEqual(['/api/auth/demo/request-code', '/api/auth/demo/confirm-code']);
    expect(calls[1].body).toMatchObject({name: phone.name});
    const other = transport();
    expect(await requestChallenge('phone', phone.destination, 'en', local)).toBe(code);
    await verifyChallenge(phone, code, '', 'en', false);
    expect(other.map(c => c.path)).toEqual(['/api/auth/phone-number/send-otp', '/api/auth/phone-number/verify']);
  });
});
