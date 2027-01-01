'use client';

import {useToast} from '@/components/ui/toast';

import {useState} from 'react';
import {accountDestinations} from './account/account-destinations';
import {useLocale, useTranslations} from 'next-intl';
import {Link} from '@/i18n/navigation';
import {AuthRequestError, authRequest} from '@/lib/auth';
import {useStoreSession} from './auth/session-provider';
import {SidebarGroup} from './sidebar-group';
import {Button} from './ui/button';
import {DialogClose} from './ui/dialog';

export function SidebarAccount({name, onSignOut}: {name: string; onSignOut: () => void}) {
  const t = useTranslations();
  const toast = useToast();
  const locale = useLocale();
  const {refresh} = useStoreSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function signOut() {
    setBusy(true);
    setError('');
    try {
      await authRequest('/sign-out', locale, {});
      await refresh(true);
      toast('info', t('Auth.signedOut'));
      onSignOut();
    } catch (failure) {
      const message = failure instanceof AuthRequestError && failure.retryAfter
        ? t('Auth.errors.rateLimited', {seconds: failure.retryAfter}) : t('Auth.errors.signOutFailed');
      setError(message);
      toast('error', message, 'inline');
    } finally {setBusy(false);}
  }
  return <>
    <div>
      <Button icon={busy ? 'wait' : 'signOut'} variant="outline" className="sidebar-action w-full" disabled={busy} onClick={() => void signOut()}>
        {t(busy ? 'Auth.working' : 'Auth.signout')}
      </Button>
      {error && <p role="alert">{error}</p>}
    </div>
    <nav className="sidebar-account-links" aria-label={t('Sidebar.cabinet')}>
      <SidebarGroup title={t('Sidebar.cabinet')}>{accountDestinations.map(({id, href, label, icon: Icon}) => <li key={href}>
        <DialogClose asChild><Link href={href}><Icon aria-hidden="true" /><span className="min-w-0">{id === 'profile' && name ? name : t(label)}</span></Link></DialogClose>
      </li>)}</SidebarGroup>
    </nav>
  </>;
}
