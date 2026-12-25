'use client';

import {useEffect, useRef, useState} from 'react';
import {useLocale, useTranslations} from 'next-intl';
import {FiUserCheck, IoMailOutline, IoMdPhonePortrait} from '@/components/ui/store-icons';
import {Button} from '@/components/ui/button';
import {Dialog, DialogContent} from '@/components/ui/dialog';
import {useToast} from '@/components/ui/toast';
import {countdown, VerificationFields} from '@/components/auth/auth-fields';
import {useStoreSession} from '@/components/auth/session-provider';
import {authErrorKey, authRequest, AuthRequestError, codeLifetimeSeconds, localCodeFromResponse, resendDelaySeconds} from '@/lib/auth';
import type {Challenge} from '@/lib/identity-flow';
import type {Contacts, Profile} from '@/lib/profile';
import {contactEmail} from '@/lib/place-order';
import {normalizePhone, phoneFormat} from '@/lib/phone';
import '../auth/auth.css';

type Props = {profile: Profile; disabled: boolean; onSaved: (profile: Profile) => void};

export function ProfileContacts(props: Props) {
  const t = useTranslations('Profile');
  return <section className="profile-panel">
    <h2 className="sr-only">{t('contacts')}</h2>
    <div className="profile-contact">
      <ContactField {...props} channel="email" />
      <ContactField {...props} channel="phone" />
      <p id="profile-contact-help">{t('contactHelp')}</p>
    </div>
  </section>;
}

function ContactField({profile, channel, disabled, onSaved}: Props & {channel: keyof Contacts}) {
  const t = useTranslations('Profile');
  const auth = useTranslations('Auth');
  const checkout = useTranslations('Checkout');
  const locale = useLocale();
  const toast = useToast();
  const {features} = useStoreSession();
  const phone = channel === 'phone';
  const demo = phone && features.hosted;
  const Icon = phone ? IoMdPhonePortrait : IoMailOutline;
  const login = profile[channel];
  const verified = phone ? profile.phoneVerified : profile.emailVerified;
  const [draft, setDraft] = useState<{value: string; revision: string} | null>(null);
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(0);
  const [resendAt, setResendAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const lock = useRef(false);
  const value = draft?.value ?? profile.contacts[channel];
  const matchesLogin = !!login && value === login;
  const remaining = challenge ? Math.max(0, Math.ceil((challenge.expiresAt - now) / 1000)) : 0;
  const wait = Math.max(0, Math.ceil((resendAt - now) / 1000));
  const timing = !!(remaining || wait);
  useEffect(() => {
    if (!timing) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [timing]);
  useEffect(() => {
    if (challenge && !busy) form.current?.querySelector<HTMLInputElement>('[name=code]')?.focus();
  }, [busy, challenge]);

  function close() {
    setChallenge(null); setCode(''); setError('');
  }

  async function verify(confirm: boolean) {
    if (lock.current || disabled || !draft || (confirm && !remaining) || (!confirm && wait)) return;
    const destination = phone ? normalizePhone(value) : value.trim().toLowerCase();
    if (phone ? !phoneFormat.test(destination) : !contactEmail.safeParse(destination).success) {
      setError(auth(phone ? 'errors.phone' : 'errors.email'));
      input.current?.focus();
      return;
    }
    const body = {owner: profile.owner, revision: draft.revision, [channel]: destination};
    lock.current = true;
    setBusy(true); setError('');
    try {
      if (confirm) {
        const result = await authRequest('/profile/confirm-contact', locale, {...body, code}) as {profile?: Profile};
        if (result.profile?.owner !== profile.owner) throw new AuthRequestError('ACCOUNT_CHANGED');
        setDraft(null); setResendAt(0); close();
        onSaved(result.profile);
        toast('success', t('saved'), 'inline');
        return;
      }
      const data = await authRequest('/profile/request-' + channel, locale, body) as {sent?: boolean; demoCode?: string};
      if (!data.sent) throw new AuthRequestError('UNAVAILABLE');
      const prefill = demo && data.demoCode && /^\d{6}$/.test(data.demoCode) ? data.demoCode :
        !features.hosted && (phone || features.localEmail) ? localCodeFromResponse(data) : '';
      const time = Date.now();
      setNow(time); setResendAt(time + resendDelaySeconds * 1000); setCode(prefill);
      setChallenge({kind: channel, destination, expiresAt: time + codeLifetimeSeconds * 1000, prefilled: !!prefill});
    } catch (failure) {
      const key = authErrorKey(failure);
      const seconds = failure instanceof AuthRequestError ? failure.retryAfter : 0;
      if (seconds) {
        const time = Date.now();
        setNow(time); setResendAt(time + seconds * 1000);
      }
      if (key === 'expired' || key === 'attempts') {
        setChallenge(current => current && {...current, exhausted: key === 'attempts', expiresAt: 0});
      }
      if (confirm) setCode('');
      const reason = failure instanceof AuthRequestError ? failure.code : '';
      if (reason === 'CONTACT_UNAVAILABLE') {
        setError(auth(demo ? 'errors.demoNumberInUse' : phone ? 'errors.phoneInUse' : 'errors.emailInUse'));
        if (!challenge) requestAnimationFrame(() => input.current?.focus());
      } else if (reason === 'ACCOUNT_CHANGED') {
        setError(auth('errors.contactChanged'));
      } else if (reason === 'SESSION_NOT_FRESH' || reason === 'UNAUTHORIZED') {
        setError(auth('errors.freshSignIn'));
      } else if (key === 'unavailable') {
        setError(auth(confirm ? 'errors.confirmFailed' : 'errors.codeRequestFailed'));
      } else setError(auth('errors.' + key, {seconds}));
    } finally {
      lock.current = false; setBusy(false);
    }
  }

  const status = <small>{verified && <FiUserCheck size={15} aria-hidden="true" />}
    {t(verified ? 'verified' : 'unverified')}</small>;
  return <form className="checkout-field" onSubmit={event => {event.preventDefault(); void verify(false);}} noValidate>
    <div className="profile-contact-label">
      <label htmlFor={'profile-' + channel}><Icon size={16} aria-hidden="true" />{checkout(channel)}</label>
      {matchesLogin && status}
    </div>
    <input ref={input} id={'profile-' + channel} name={channel} type={phone ? 'tel' : 'email'}
      autoComplete={demo ? 'off' : phone ? 'tel' : 'email'} maxLength={phone ? 30 : 254}
      placeholder={t('unset')} value={value} disabled={busy || disabled}
      aria-invalid={!!error && !challenge}
      aria-describedby={'profile-contact-help' + (error && !challenge ? ' profile-error-' + channel : '')}
      onChange={event => {
        setError('');
        setDraft({revision: draft?.revision ?? profile.contactRevision[channel], value: event.target.value});
      }} />
    {login && !matchesLogin && <div className="profile-login-contact">
      <small>{t('accountContact', {value: login})}</small>{status}
    </div>}
    {error && !challenge && <p id={'profile-error-' + channel} role="alert">{error}</p>}
    {draft && <div className="profile-actions">
      <Button variant="cancel" disabled={busy} onClick={() => {setDraft(null); close(); input.current?.focus();}}>{t('cancel')}</Button>
      <Button icon={busy || wait ? 'wait' : 'send'} type="submit" variant="outline" disabled={busy || disabled || !!wait}>
        {busy ? auth('working') : wait ? countdown(wait) : auth(demo ? 'getDemoCode' : 'sendCode')}
      </Button>
    </div>}
    <Dialog open={!!challenge} onOpenChange={open => {if (!open && !busy) close();}}>
      {challenge && <DialogContent title={t(phone ? 'changePhone' : 'changeEmail')} closeLabel={auth('close')}
        className="auth-dialog max-w-lg" bodyClassName="auth-body" preventOutsideDismiss
        onCloseAutoFocus={event => {event.preventDefault(); input.current?.focus();}}>
        <div className="auth-content">
          <form ref={form} onSubmit={event => {event.preventDefault(); event.stopPropagation(); void verify(true);}}>
            <fieldset disabled={busy}>
              <VerificationFields challenge={challenge} localEmail={!features.hosted && features.localEmail}
                demo={demo} profile remaining={remaining} code={code} onCode={value => {setError(''); setCode(value);}} />
              <Button icon={busy ? 'wait' : 'save'} className="auth-submit" type="submit" disabled={!remaining || code.length !== 6}>
                {busy ? auth('working') : t('confirmContact')}
              </Button>
            </fieldset>
          </form>
          {error && <p role="alert" className="auth-notice auth-error">{error}</p>}
          {wait ? <p className="auth-countdown" role="timer">{auth(demo ? 'newDemoCodeAfter' : 'resendAfter')} <span>{countdown(wait)}</span></p> :
            <Button icon="retry" disabled={busy} variant="outline" onClick={() => void verify(false)}>{auth(demo ? 'newDemoCode' : 'resend')}</Button>}
          <Button variant="cancel" disabled={busy} onClick={close}>{t('cancel')}</Button>
        </div>
      </DialogContent>}
    </Dialog>
  </form>;
}
