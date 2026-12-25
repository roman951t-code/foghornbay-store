'use client';

import {FcGoogle, IoMailOutline, IoMdArrowBack, IoMdPhonePortrait} from '@/components/ui/store-icons';
import {useTranslations} from 'next-intl';
import {useId} from 'react';
import {Button} from '@/components/ui/button';
import {identityMethod, type AuthMode} from '@/lib/identity-flow';

export function AuthOptions({mode, busy, googleEnabled, googleBlocked, onGoogle, onMode}: {
  mode: AuthMode; busy: boolean; googleEnabled: boolean; googleBlocked: boolean;
  onGoogle: () => void; onMode: (mode: AuthMode) => void;
}) {
  const t = useTranslations('Auth');
  const googleNotice = useId();
  const {isPhone: phone, registration: register, alternative} = identityMethod(mode);
  return <div className="auth-options">
    <Button variant="outline" aria-describedby={googleEnabled ? undefined : googleNotice}
      disabled={busy || !googleEnabled || googleBlocked} onClick={onGoogle}>
      <FcGoogle aria-hidden="true" />{t('google')}
    </Button>
    {!googleEnabled && <p className="auth-provider-note" id={googleNotice}>{t('googleUnavailable')}</p>}
    <Button variant="outline" disabled={busy} onClick={() => onMode(alternative)}>
      {phone ? <IoMailOutline aria-hidden="true" /> : <IoMdPhonePortrait aria-hidden="true" />}
      <span className="hidden min-[384px]:inline">{t(phone ? 'withEmail' : 'phone')}</span>
      <span className="min-[384px]:hidden">{t(phone ? 'shortEmail' : 'shortPhone')}</span>
    </Button>
    {mode === 'signin' && <Button variant="outline" disabled={busy} onClick={() => onMode('emailCode')}>
      <IoMailOutline aria-hidden="true" />{t('emailCode')}
    </Button>}
    <div className="auth-account-action">
      {register ? <Button variant="outline" disabled={busy} onClick={() => onMode('signin')}>
        <IoMdArrowBack aria-hidden="true" />{t('back')}
      </Button> : <Button icon="register" variant="outline" disabled={busy} onClick={() => onMode(phone ? 'phoneRegister' : 'register')}>
        {t('register')}
      </Button>}
    </div>
  </div>;
}
