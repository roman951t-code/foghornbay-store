'use client';

import {FiInfo} from '@/components/ui/store-icons';
import {Eye, EyeOff} from 'lucide-react';
import {useId, useState, type ComponentProps} from 'react';
import type {Challenge} from '@/lib/identity-flow';
import {useTranslations} from 'next-intl';

type FieldProps = ComponentProps<'input'> & {label: string; hint?: string};

export function AuthField({label, hint, type, ...props}: FieldProps) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const t = useTranslations('Auth');
  const password = type === 'password';
  return <div className="auth-field">
    <label htmlFor={id}>{label}{props.required && <span aria-hidden="true"> *</span>}</label>
    <div className="relative">
      <input {...props} id={id} type={password && visible ? 'text' : type}
        className={password ? 'pe-12' : undefined} aria-describedby={hint ? id + '-hint' : props['aria-describedby']} />
      {password && <button type="button" className="auth-reveal" aria-label={t(visible ? 'hidePassword' : 'showPassword')}
        aria-pressed={visible} onClick={() => setVisible(!visible)}>
        {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
      </button>}
    </div>
    {hint && <p id={id + '-hint'} className="text-sm text-muted-foreground">{hint}</p>}
  </div>;
}

export function countdown(seconds: number) {
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
}

export function VerificationFields({challenge, localEmail, demo = false, profile = false, remaining, code, onCode}: {
  challenge: Challenge; localEmail: boolean; demo?: boolean; profile?: boolean; remaining: number; code: string; onCode: (value: string) => void;
}) {
  const t = useTranslations('Auth');
  const id = useId();
  const phone = challenge.kind === 'phone';
  const mailbox = challenge.kind === 'demoMailbox';
  // The hosted phone demo displays a server-issued value for confirmation only.
  const fixedCode = demo && phone && !profile && challenge.prefilled;
  const reset = challenge.kind === 'reset';
  return <div className="auth-verification">
    <div>
      <h3>{t(mailbox ? 'demoMailboxTitle' : profile ? 'confirmCode' : demo ? 'demoCodeTitle' : phone ? 'confirmPhoneTitle' : reset ? 'recover' : 'confirmCode')}</h3>
      <p role={mailbox ? 'status' : undefined} className="mt-1 wrap-anywhere text-muted-foreground">
        {mailbox ? t('demoMailbox') : t.rich(demo ? 'demoCodeFor' : reset ? 'resetSent' : 'codeSent', {destination: challenge.destination, strong: text => <strong>{text}</strong>})}
      </p>
    </div>
    <div className="auth-info" id={id}>
      <FiInfo size={18} aria-hidden="true" />
      <div>
        <p className="font-medium">{t(mailbox ? 'mailboxCode' : !demo && phone ? 'phoneInstructions' : 'code')}</p>
        <p>{t(demo ? profile ? 'demoContactHint' : 'demoCodeHint' : 'attemptHint')}</p>
        {!demo && (phone || localEmail) && <p className="text-muted-foreground">
          {t(phone ? (challenge.prefilled ? 'demoPhone' : 'localPhone') : (challenge.prefilled ? 'demoEmail' : 'localEmail'))}
        </p>}
        {remaining > 0 ? <p role="timer" aria-live="off">{t('expiresIn', {time: countdown(remaining)})}</p> :
          <p role="status">{t(challenge.exhausted ? 'errors.attempts' : 'errors.expired')}</p>}
      </div>
    </div>
    <div className="auth-code">
      <input name="code" aria-label={t(mailbox ? 'mailboxCode' : 'code')} aria-describedby={id} autoComplete={demo ? 'off' : 'one-time-code'} inputMode="numeric"
        required={!fixedCode} pattern="[0-9]{6}" value={remaining ? code : ''} readOnly={fixedCode || !remaining}
        onPaste={event => {
          if (fixedCode) return;
          const digits = event.clipboardData.getData('text').replace(/\D/g, '');
          if (remaining && digits.length === 6) {
            event.preventDefault();
            onCode(digits);
          }
        }}
        onChange={event => {
          if (!fixedCode) onCode(event.target.value.replace(/\D/g, '').slice(0, 6));
        }} />
    </div>
  </div>;
}
