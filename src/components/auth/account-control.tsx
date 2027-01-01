'use client';

import {useToast} from '@/components/ui/toast';

import {accountDestinations} from '@/components/account/account-destinations';
import {FiLogIn, FiUser} from '@/components/ui/store-icons';
import {LoadingState} from '@/components/ui/loading';
import {LoaderCircle} from 'lucide-react';
import {useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent} from 'react';
import {useLocale, useTranslations} from 'next-intl';
import {Link, getPathname} from '@/i18n/navigation';
import {type StoreLocale} from '@/i18n/routing';
import {authErrorKey, AuthRequestError, authRequest, authReturnUrls, codeLifetimeSeconds,
  googleErrorReturn, googleSignInDestination, localCodeFromResponse, resendDelaySeconds} from '@/lib/auth';
import {Button, buttonVariants} from '@/components/ui/button';
import {Dialog, DialogClose, DialogContent, DialogTrigger} from '@/components/ui/dialog';
import {AuthField, VerificationFields, countdown} from './auth-fields';
import {identityMethod, requestChallenge, verifyChallenge, type AuthMode, type Challenge} from '@/lib/identity-flow';
import {AuthOptions} from './auth-options';
import {useStoreSession} from './session-provider';
import './auth.css';

type ErrorKey = ReturnType<typeof authErrorKey> | 'mismatch' | 'name' | 'google' | 'googleCancelled' | 'signOutFailed' | 'invalidDemoCode';

// The header already has a separate wishlist shortcut.
const dialogDestinations = accountDestinations.filter(({id}) => id !== 'wishlist');

export function AccountControl({inMenu = false, checkout = false}: {inMenu?: boolean; checkout?: boolean}) {
  const t = useTranslations('Auth');
  const toast = useToast();
  const destinationLabel = useTranslations();
  const locale = useLocale() as StoreLocale;
  const {session, checking, features, refresh} = useStoreSession();
  const {hosted} = features;
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<AuthMode>('signin');
  const {isPhone, registration, needsConsent} = identityMethod(mode);
  const [accepted, setAccepted] = useState(false);
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<ErrorKey | null>(null);
  const [notice, setNotice] = useState<'resetDone' | null>(null);
  const [pendingName, setPendingName] = useState('');
  const [busy, setBusy] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [blockedUntil, setBlockedUntil] = useState(0);
  const [now, setNow] = useState(0);
  const running = useRef(false);
  const dismissedDuringRequest = useRef(false);
  const errorRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const focusNewForm = useRef(false);
  const focusCode = useRef(false);
  const passwordHint = useId();
  const reset = challenge?.kind === 'reset';
  const newPassword = (!challenge && mode === 'register') || reset;
  const secondsLeft = (until: number) => Math.max(0, Math.ceil((until - now) / 1000));
  const remaining = challenge ? secondsLeft(challenge.expiresAt) : 0;
  const resendWait = secondsLeft(Math.max(resendAt, blockedUntil));
  const rateWait = secondsLeft(blockedUntil);
  const timerActive = remaining > 0 || resendWait > 0;
  const unavailable = session.status === 'unavailable';
  const authenticated = session.status === 'authenticated';

  useEffect(() => {
    if (!timerActive) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [timerActive]);

  useEffect(() => {
    // Static pages remount the header when the session resolves. Consume the marker only then.
    if (inMenu || checkout || checking) return;
    const failure = googleErrorReturn(window.location.href);
    if (!failure) return;
    const frame = requestAnimationFrame(() => {
      window.history.replaceState(window.history.state, '', failure.path);
      setError(failure.cancelled ? 'googleCancelled' : 'google');
      setOpen(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [inMenu, checkout, checking]);

  function showError(value: ErrorKey) {
    setError(value);
    requestAnimationFrame(() => errorRef.current?.focus());
  }

  function clearIdentity() {
    setMode('signin'); setChallenge(null); setError(null); setNotice(null);
    setPassword(''); setConfirmation(''); setCode(''); setAccepted(false);
    setName(''); setEmail(''); setPhone('');
  }

  function changeMode(next: AuthMode) {
    focusNewForm.current = true;
    setAccepted(false);
    if (hosted && next !== mode) {
      setBlockedUntil(0);
      setResendAt(0);
    }
    setMode(next); setChallenge(null); setError(null); setNotice(null);
    setPassword(''); setConfirmation(''); setCode('');
  }

  // Focus the replacement form before the shopper can move to another field.
  useLayoutEffect(() => {
    if (!focusNewForm.current) return;
    focusNewForm.current = false;
    if (open) formRef.current?.querySelector('input')?.focus();
  }, [mode, challenge, open]);

  async function run(action: () => Promise<void>, operation?: 'resend' | 'signOut') {
    if (running.current) return;
    dismissedDuringRequest.current = false;
    running.current = true; setBusy(true); setError(null); setNotice(null);
    try { await action(); }
    catch (failure) {
      const reason = authErrorKey(failure);
      const key = operation === 'signOut' && (reason === 'unavailable' || reason === 'network') ? 'signOutFailed' : reason;
      if (failure instanceof AuthRequestError && failure.retryAfter) {
        const time = Date.now();
        setNow(time);
        // A refused resend leaves the current code valid until its original expiry.
        if (hosted && operation === 'resend') setResendAt(time + failure.retryAfter * 1000);
        else setBlockedUntil(time + failure.retryAfter * 1000);
      }
      if (dismissedDuringRequest.current) return;
      // A rejected prefilled code cannot be corrected by the shopper.
      const invalidDemo = key === 'invalidCode' && hosted && challenge?.kind === 'phone' && challenge.prefilled;
      if (invalidDemo || key === 'expired' || key === 'attempts') {
        setChallenge(current => current && {...current, expiresAt: 0, exhausted: key === 'attempts'});
      }
      showError(invalidDemo ? 'invalidDemoCode' : key);
      if (key === 'network' || key === 'unavailable' || key === 'signOutFailed') toast('error', t('errors.' + key), 'inline');
    } finally { running.current = false; setBusy(false); }
  }

  useEffect(() => {
    if (!busy && !checking && open && challenge && focusCode.current) {
      focusCode.current = false;
      formRef.current?.querySelector<HTMLInputElement>('[name=code]')?.focus();
    }
  }, [busy, checking, open, challenge]);

  function issued(kind: Challenge['kind'], destination: string, prefill: string, displayName?: string) {
    const time = Date.now();
    setNow(time); setResendAt(time + resendDelaySeconds * 1000);
    // A delayed reply must not restore a previous shopper's contact details on reopen.
    if (dismissedDuringRequest.current) return;
    setChallenge({kind, destination, name: displayName, prefilled: !!prefill, expiresAt: time + codeLifetimeSeconds * 1000});
    setPassword(''); setConfirmation(''); setCode(prefill);
    focusCode.current = true;
  }

  async function sendCode(kind: Challenge['kind'], destination: string, displayName?: string) {
    issued(kind, destination, await requestChallenge(kind, destination, locale, features), displayName);
  }

  async function signedIn(displayName?: string) {
    let nameFailed = false;
    if (displayName) {
      try { await authRequest('/update-user', locale, {name: displayName}); }
      catch { setPendingName(displayName); nameFailed = true; }
    }
    clearIdentity();
    const next = await refresh(true);
    if (next.status === 'authenticated') {
      toast(nameFailed ? 'warning' : 'success', t(nameFailed ? 'nameNotSaved' : 'signedIn'));
      if (!nameFailed) setOpen(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (rateWait || busy || (!challenge && needsConsent && !accepted)) return;
    if (newPassword && password !== confirmation) { showError('mismatch'); return; }
    if (registration && !challenge && !name.trim()) { showError('name'); return; }
    void run(async () => {
      if (challenge) {
        if (!remaining) { showError('expired'); return; }
        const next = await verifyChallenge(challenge, code, password, locale, hosted);
        if (next === 'requiresEmail') {
          issued('demoMailbox', challenge.destination, '');
          return;
        }
        if (challenge.kind === 'reset') {
          await refresh(true);
          if (!dismissedDuringRequest.current) { changeMode('signin'); setNotice('resetDone'); toast('success', t('resetDone'), 'inline'); }
        } else await signedIn(hosted ? undefined : challenge.name);
      } else if (mode === 'signin') {
        await authRequest('/sign-in/email', locale, {email: email.trim(), password});
        await signedIn();
      } else if (mode === 'register') {
        const response = await authRequest('/sign-up/email', locale, {email: email.trim(), password, name: name.trim()});
        issued('verify', email.trim(), !hosted && features.localEmail ? localCodeFromResponse(response) : '');
      } else if (isPhone) {
        await sendCode('phone', phone.trim(), registration ? name.trim() : undefined);
      } else await sendCode(mode === 'recover' ? 'reset' : mode === 'verifyEmail' ? 'verify' : 'email', email.trim());
    });
  }

  function google() {
    void run(async () => {
      const result = await authRequest('/sign-in/social', locale, {provider: 'google', ...authReturnUrls(window.location.href), disableRedirect: true});
      if (!dismissedDuringRequest.current) window.location.assign(googleSignInDestination(result));
    });
  }

  const demoPhone = hosted && isPhone && challenge?.kind !== 'demoMailbox';
  const endedDemo = demoPhone && challenge?.kind === 'phone' && !remaining;
  const label = checking ? 'checking' : authenticated ? 'account' : unavailable ? 'sessionUnavailable' : 'signin';
  const title = session.status !== 'guest' || checking ? t(label) : t(registration ? 'register' : 'signin');
  const passwordFields = <>
    <AuthField type="password" name="password" label={t(reset ? 'newPassword' : 'password')}
      aria-describedby={newPassword ? passwordHint : undefined}
      value={password} onChange={event => setPassword(event.target.value)} required minLength={newPassword ? 8 : undefined}
      maxLength={128} autoComplete={newPassword ? 'new-password' : 'current-password'} />
    {newPassword && <AuthField type="password" name="confirmation" label={t('confirmation')} value={confirmation}
      onChange={event => setConfirmation(event.target.value)} required minLength={8} maxLength={128} autoComplete="new-password" />}
  </>;
  const submitLabel = demoPhone ? challenge ? 'confirmDemoCode' : 'getDemoCode' :
    challenge ? reset ? 'savePassword' : challenge.kind === 'phone' ? 'confirmPhone' : 'verifyCode' :
    mode === 'signin' || mode === 'register' ? 'continue' : 'sendCode';
  const submitIcon = busy ? 'wait' : challenge ? reset ? 'save' : 'confirm' :
    mode === 'signin' || mode === 'register' ? 'next' : 'send';
  const feedback = error && <div ref={errorRef} tabIndex={-1} role="alert" className="auth-notice auth-error">
    {t('errors.' + error, {seconds: hosted ? rateWait || resendWait : rateWait})}
    {error === 'emailNotVerified' && <Button icon="email" variant="outline" className="mt-3 w-full" disabled={busy} onClick={() => changeMode('verifyEmail')}>{t('verifyEmail')}</Button>}
  </div>;
  const waiting = !challenge && mode !== 'signin' && resendWait > 0;

  return <>
    <Dialog open={open} onOpenChange={value => {
      setOpen(value);
      if (!value) {
        dismissedDuringRequest.current = running.current;
        clearIdentity();
      }
    }}>
      <DialogTrigger asChild>
        <Button variant={checkout ? 'default' : inMenu ? 'outline' : 'icon'}
          className={checkout ? 'checkout-login' : inMenu ? 'sidebar-action w-full' : 'header-account border-0'}
          aria-label={t(label)} title={inMenu || checkout ? undefined : t(label)} aria-busy={checking}>
          {checking ? <LoaderCircle className="size-control-icon motion-safe:animate-spin" aria-hidden="true" /> :
            inMenu || checkout ? <FiLogIn className="size-control-icon" aria-hidden="true" /> : <FiUser className="size-5" aria-hidden="true" />}
          {(inMenu || checkout) && <span>{t(label)}</span>}
        </Button>
      </DialogTrigger>
      <DialogContent title={title} closeLabel={t('close')} preventOutsideDismiss={!authenticated}
        onCloseAutoFocus={event => {
          // Signing in replaces the guest cart subtree, including the original dialog trigger.
          if (!checkout || document.querySelector('.checkout-login')) return;
          const heading = document.querySelector<HTMLElement>('.checkout-page h1');
          if (heading && document.activeElement === document.body) {
            event.preventDefault();
            heading.focus();
          }
        }}
        onOpenAutoFocus={event => {
          const input = formRef.current?.querySelector('input');
          if (input) { event.preventDefault(); input.focus({preventScroll: true}); }
        }}
        className="auth-dialog max-w-lg"
        overlayClassName="bg-black/35 dark:bg-black/55" bodyClassName="auth-body">
        <div className={authenticated ? 'auth-content auth-signed-in' : 'auth-content'}>
          {checking ? <LoadingState label={t('checking')} /> : unavailable ? <>
            <p role="alert" className="text-muted-foreground">{t('sessionHelp')}</p>
            <Button icon="retry" onClick={() => void refresh()}>{t('retry')}</Button>
          </> : authenticated ? <>
            <p className="text-lead font-semibold wrap-anywhere">{t('greeting', {name: session.user.name || t('customer')})}</p>
            <p className="text-sm leading-relaxed text-muted-foreground">{t('accountHelp')}</p>
            {dialogDestinations.map(({href, label, icon: Icon}) => <DialogClose key={href} asChild>
              <Link href={href} className={buttonVariants({variant: 'outline'})}>
                <Icon aria-hidden="true" />{destinationLabel(label)}
              </Link>
            </DialogClose>)}
            {pendingName && <><p role="alert">{t('nameNotSaved')}</p><Button icon="retry" disabled={busy} onClick={() => void run(async () => {
              await authRequest('/update-user', locale, {name: pendingName}); setPendingName(''); await refresh(true);
            })}>{t('retry')}</Button></>}
            <Button icon={busy ? 'wait' : 'signOut'} variant="outline" disabled={busy || rateWait > 0} onClick={() => void run(async () => {
              await authRequest('/sign-out', locale, {}); setPendingName(''); changeMode('signin');
              await refresh(true); toast('info', t('signedOut')); setOpen(false);
            }, 'signOut')}>{t(busy ? 'working' : 'signout')}</Button>
          </> : <>
            <p className="sr-only">{t('intro')}</p>
            {demoPhone && !challenge && <p className="auth-notice">{t('demoDetails')}</p>}
            {notice === 'resetDone' && <p role="status" className="auth-notice">{t('resetDone')}</p>}
            {endedDemo && !error && <p role="status" className="auth-notice">{t(challenge.exhausted ? 'errors.attempts' : 'errors.expired')}</p>}
            {!endedDemo && <form ref={formRef} onSubmit={submit} key={challenge?.kind ?? mode}>
              <fieldset disabled={busy}>
                <legend className="sr-only">{t(demoPhone ? submitLabel : challenge ? 'confirmCode' : mode)}</legend>
                <div className="auth-fields">
                  {challenge ? <>
                    <VerificationFields challenge={challenge} remaining={remaining} localEmail={!hosted && features.localEmail} demo={demoPhone}
                      code={code} onCode={setCode} />
                    {reset && passwordFields}
                  </> : <>
                    {registration && <AuthField label={t('name')} name="name" value={name}
                      onChange={event => setName(event.target.value)} autoComplete={demoPhone ? 'off' : 'name'} maxLength={100} required />}
                    {isPhone ? <AuthField label={t('phoneLabel')} hint={t('phoneHint')} name="phone" type="tel"
                      placeholder={demoPhone ? '+1 202 555 0123' : undefined}
                      value={phone} onChange={event => setPhone(event.target.value)} autoComplete={demoPhone ? 'off' : 'tel'} maxLength={30} required /> :
                      <AuthField label={t('email')} name="email" type="email" value={email}
                        onChange={event => setEmail(event.target.value)} autoComplete="email" maxLength={254} required />}
                    {(mode === 'signin' || mode === 'register') && passwordFields}
                  </>}
                </div>
                {newPassword && <p id={passwordHint} className="auth-password-hint">{t('passwordHint')}</p>}
                <Button icon={submitIcon} type="submit" className="auth-submit" aria-busy={busy} disabled={rateWait > 0 || waiting ||
                  (challenge ? !remaining : needsConsent && !accepted)}>
                  {t(busy ? 'working' : submitLabel)}
                </Button>
                {needsConsent && !challenge && <label className="auth-consent">
                  <span>{t.rich('consent', {terms: text => <a href={getPathname({locale, href: '/terms'}) + '#account'}
                    target="_blank" rel="noreferrer" title={t('termsLink')}>{text}</a>})}
                    {!registration && <small>{t('autoAccount')}</small>}
                  </span>
                  <input type="checkbox" name="consent" required checked={accepted} onChange={e => setAccepted(e.target.checked)} />
                </label>}
              </fieldset>
            </form>}
            {feedback}
            {(waiting || challenge && resendWait > 0) && <p role="timer" aria-live="off" className="auth-countdown">
              {t(demoPhone ? 'newDemoCodeAfter' : 'resendAfter')} <span>{countdown(resendWait)}</span>
            </p>}
            {challenge ? <>
              {!resendWait && <Button icon="retry" variant={endedDemo ? 'default' : 'outline'} disabled={busy}
                onClick={() => void run(() => sendCode(challenge.kind, challenge.destination, challenge.name), 'resend')}>{t(demoPhone ? 'newDemoCode' : 'resend')}</Button>}
              <Button icon={mode === 'phone' ? 'back' : 'edit'} variant="outline" disabled={busy} onClick={() => changeMode(mode)}>
                {t(mode === 'phone' ? 'back' : 'changeDetails')}
              </Button>
            </> : mode === 'signin' ? <Button icon="password" variant="outline" disabled={busy} onClick={() => changeMode('recover')}>
              {t('forgotPassword')}
            </Button> : !registration && !isPhone && <Button icon="back" variant="outline" disabled={busy} onClick={() => changeMode('signin')}>
              {t(mode === 'recover' ? 'remember' : 'back')}
            </Button>}
            <AuthOptions mode={mode} busy={busy} googleEnabled={features.google}
              googleBlocked={!hosted && rateWait > 0 || registration && !accepted} onGoogle={google} onMode={changeMode} />
          </>}
          {authenticated && feedback}
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
