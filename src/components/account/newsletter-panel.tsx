'use client';

import {useToast} from '@/components/ui/toast';

import {IoMailOutline} from '@/components/ui/store-icons';
import {useLocale, useTranslations} from 'next-intl';
import {useEffect, useRef, useState, type FormEvent} from 'react';
import {changeSubscription, confirmSubscriptionEmail, readSubscription} from '@/app/actions/account-preferences';
import type {Challenge} from '@/lib/identity-flow';
import {VerificationFields, countdown} from '@/components/auth/auth-fields';
import {useStoreSession} from '@/components/auth/session-provider';
import {Button} from '@/components/ui/button';
import {LoadingState} from '@/components/ui/loading';
import {Dialog, DialogContent} from '@/components/ui/dialog';
import {codeLifetimeSeconds, localCodeFromResponse, resendDelaySeconds} from '@/lib/auth';
import type {NewsletterState} from '@/lib/newsletter';
import '@/components/auth/auth.css';
import './newsletter.css';

export function NewsletterPanel() {
  const {session} = useStoreSession();
  return session.status === 'authenticated' ? <Preference key={session.user.id} owner={session.user.id} /> : null;
}

function Preference({owner}: {owner: string}) {
  const t = useTranslations('Newsletter');
  const auth = useTranslations('Auth');
  const toast = useToast();
  const locale = useLocale();
  const {features} = useStoreSession();
  const [state, setState] = useState<NewsletterState | null>(null);
  const [address, setAddress] = useState('');
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [code, setCode] = useState('');
  const [retryAt, setRetryAt] = useState(0);
  const [now, setNow] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const revision = useRef(0);
  const saving = useRef(false);
  const dialogClosed = useRef(false);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const subscribeButton = useRef<HTMLButtonElement>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  const secondsLeft = (until: number) => Math.max(0, Math.ceil((until - now) / 1000));
  const wait = secondsLeft(retryAt);
  const remaining = secondsLeft(challenge?.expiresAt ?? 0);
  const ticking = wait > 0 || remaining > 0;

  useEffect(() => {
    let active = true;
    const read = () => {
      if (document.visibilityState !== 'visible' || saving.current) return;
      const request = ++revision.current;
      readSubscription(owner).then(value => {
        if (active && request === revision.current) {setState(value); setReadFailed(false);}
      }, () => {if (active && request === revision.current) setReadFailed(true);});
    };
    read();
    document.addEventListener('visibilitychange', read);
    return () => {active = false; document.removeEventListener('visibilitychange', read);};
  }, [owner, attempt]);

  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking]);

  async function run(action: () => Promise<void>, failure: 'failed' | 'verifyFailed' = 'failed') {
    if (saving.current) return;
    saving.current = true;
    ++revision.current;
    setBusy(true); setError(''); setNotice('');
    try {await action();}
    catch {setError(t(failure)); toast('error', t(failure), 'inline'); setAttempt(n => n + 1);}
    finally {saving.current = false; setBusy(false);}
  }

  function verify(event: FormEvent, confirm = false) {
    event.preventDefault();
    if (features.hosted) return;
    const email = (state?.email || address).trim().toLowerCase();
    void run(async () => {
      dialogClosed.current = false;
      const result = await confirmSubscriptionEmail(owner, email, confirm ? code : null, locale);
      const time = Date.now();
      setNow(time);
      if (result.status === 'sent') {
        setRetryAt(time + resendDelaySeconds * 1000);
        if (dialogClosed.current) return;
        const demoCode = features.localEmail ? localCodeFromResponse(result) : '';
        setCode(demoCode);
        setChallenge({kind: 'verify', destination: email, prefilled: !!demoCode, expiresAt: time + codeLifetimeSeconds * 1000});
      } else if (result.status === 'verified') {
        setState(await readSubscription(owner)); setChallenge(null); setCode(''); setNotice(t('verified'));
        toast('success', t('verified'), 'inline');
      } else if (result.status === 'wait') {
        setRetryAt(time + result.seconds * 1000);
      } else {
        if (result.status === 'expired' || result.status === 'attempts') {
          setChallenge(current => current && {...current, expiresAt: 0, exhausted: result.status === 'attempts'});
        }
        setError(result.status === 'invalid' ? auth(confirm ? 'errors.invalidCode' : 'errors.email') :
          result.status === 'unavailable' ? t('verifyFailed') : auth('errors.' + result.status));
        if (result.status === 'unavailable') {toast('error', t('verifyFailed'), 'inline'); setAttempt(n => n + 1);}
      }
    }, 'verifyFailed');
  }

  function toggle() {
    if (!state?.verified) return;
    void run(async () => {
      const subscribed = await changeSubscription(owner, !state.subscribed);
      setState({...state, subscribed});
      setNotice(subscribed ? '' : t('off'));
      toast('success', t(subscribed ? 'on' : 'off'));
    });
  }

  return <section aria-labelledby="newsletter-title" className="newsletter-panel">
    <div className="newsletter-heading">
      <span className="newsletter-icon"><IoMailOutline size={20} aria-hidden="true" /></span>
      <h2 id="newsletter-title">{t(state?.subscribed ? 'on' : 'title')}</h2>
    </div>
    {readFailed ? <div><p role="alert">{t('loadFailed')}</p>
      <Button icon="retry" variant="outline" onClick={() => {setError(''); setAttempt(n => n + 1);}}>{t('retry')}</Button></div> :
      !state ? <LoadingState label={t('loading')} /> : state.verified ?
        <Button ref={subscribeButton} className="newsletter-action" disabled={busy} aria-busy={busy} onClick={toggle}>
          <IoMailOutline aria-hidden="true" />{t(state.subscribed ? 'unsubscribe' : 'subscribe')}
        </Button> : features.hosted ? <p role="status">{t('verifiedAccountRequired')}</p> :
        <form className="newsletter-form" onSubmit={verify}>
          <input ref={emailInput} type="email" name="newsletterEmail" required maxLength={254} autoComplete="email" disabled={busy}
            aria-label={auth('email')} placeholder={auth('email')} readOnly={Boolean(state.email)}
            value={state.email || address} onChange={event => setAddress(event.target.value)} />
          <Button ref={confirmButton} className="newsletter-action" type="submit" aria-label={t('verify')} aria-busy={busy && !challenge} disabled={busy || wait > 0}>
            <IoMailOutline aria-hidden="true" /><span className="newsletter-full-label">{t('verify')}</span>
            <span className="newsletter-compact-label">{t('verifyShort')}</span>
          </Button>
        </form>}
    {!readFailed && !challenge && (error || notice || wait > 0 && !state?.verified) && <p className="newsletter-feedback" role={error ? 'alert' : notice === t('off') ? undefined : 'status'}>
      {error || notice || auth('resendAfter') + ' ' + countdown(wait)}
    </p>}
    <Dialog open={Boolean(!features.hosted && challenge && !state?.verified)} onOpenChange={open => {
      if (!open) {dialogClosed.current = true; setChallenge(null); setCode(''); setError('');}
    }}>
      <DialogContent title={t('confirm')} closeLabel={auth('close')} preventOutsideDismiss
        onOpenAutoFocus={event => {
          const input = document.querySelector<HTMLInputElement>('.newsletter-dialog [name=code]');
          if (input) {event.preventDefault(); input.focus();}
        }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          const button = subscribeButton.current ?? confirmButton.current;
          if (button && !button.disabled) button.focus();
          else emailInput.current?.focus();
        }}
        className="auth-dialog newsletter-dialog max-w-lg" bodyClassName="auth-body">
        {challenge && <div className="auth-content"><form onSubmit={event => verify(event, true)}>
          <VerificationFields challenge={challenge} remaining={remaining} localEmail={features.localEmail} code={code} onCode={setCode} />
          <Button icon="confirm" type="submit" className="auth-submit" aria-busy={busy} disabled={busy || !remaining}>{t('confirm')}</Button>
        </form>
          {error && <p role="alert" className="auth-notice auth-error">{error}</p>}
          {wait > 0 ? <p role="timer" className="auth-countdown">{auth('resendAfter')} <span>{countdown(wait)}</span></p> :
            <Button icon="retry" disabled={busy} variant="outline" onClick={event => verify(event)}>{auth('resend')}</Button>}
        </div>}
      </DialogContent>
    </Dialog>
  </section>;
}
