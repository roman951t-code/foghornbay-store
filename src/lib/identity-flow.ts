import {authRequest, confirmDemoPhone, localCodeFromResponse, requestDemoPhoneCode, type AuthFeatures} from './auth';

export type AuthMode = 'signin' | 'register' | 'emailCode' | 'phone' | 'phoneRegister' | 'recover' | 'verifyEmail';
export type Challenge = {
  kind: 'verify' | 'email' | 'phone' | 'reset' | 'demoMailbox'; destination: string; expiresAt: number;
  name?: string; exhausted?: boolean; prefilled?: boolean;
};

export function identityMethod(mode: AuthMode) {
  const isPhone = mode === 'phone' || mode === 'phoneRegister';
  const registration = mode === 'register' || mode === 'phoneRegister';
  const alternative: AuthMode = isPhone ? registration ? 'register' : 'signin' : registration ? 'phoneRegister' : 'phone';
  return {isPhone, registration, alternative, needsConsent: registration || mode === 'phone' || mode === 'emailCode'};
}

// Initial requests and resends must use the same purpose and prefill policy.
export async function requestChallenge(kind: Challenge['kind'], destination: string, locale: string, features: AuthFeatures) {
  if (kind === 'demoMailbox') {
    await authRequest('/demo/resend-email', locale, {channel: 'phone', destination});
    return '';
  }
  if (features.hosted && kind === 'phone') return requestDemoPhoneCode(locale, destination);
  const response = kind === 'phone'
    ? await authRequest('/phone-number/send-otp', locale, {phoneNumber: destination})
    : kind === 'reset'
      ? await authRequest('/email-otp/request-password-reset', locale, {email: destination})
      : await authRequest('/email-otp/send-verification-otp', locale, {email: destination, type: kind === 'verify' ? 'email-verification' : 'sign-in'});
  return kind === 'phone' || (!features.hosted && features.localEmail) ? localCodeFromResponse(response) : '';
}

export async function verifyChallenge({kind, destination, name}: Challenge, code: string, password: string, locale: string, hosted: boolean) {
  if (kind === 'demoMailbox') {
    await authRequest('/demo/confirm-email', locale, {channel: 'phone', destination, code});
  } else if (kind === 'phone') {
    if (hosted) return confirmDemoPhone(locale, destination, code, name);
    else await authRequest('/phone-number/verify', locale, {phoneNumber: destination, code});
  } else if (kind === 'reset') {
    await authRequest('/email-otp/reset-password', locale, {email: destination, otp: code, password});
  } else {
    await authRequest(kind === 'verify' ? '/email-otp/verify-email' : '/sign-in/email-otp', locale, {email: destination, otp: code});
  }
}
