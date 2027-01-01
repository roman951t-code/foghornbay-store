'use client';

import {useToast} from '@/components/ui/toast';
import {useEffect, useRef, useState, useTransition} from 'react';
import {Monitor, Smartphone} from 'lucide-react';
import {useTranslations} from 'next-intl';
import {AccountControl} from '@/components/auth/account-control';
import {useStoreSession} from '@/components/auth/session-provider';
import {Button} from '@/components/ui/button';
import {storeTimeZone} from '@/i18n/format';
import {useRouter} from '@/i18n/navigation';
import type {StoreLocale} from '@/i18n/routing';
import {authRequest, type AccountSessionList} from '@/lib/auth';
import {AccountNavigation} from './account-navigation';

export function SessionPage({list, locale}: {list: AccountSessionList | null; locale: StoreLocale}) {
  const t = useTranslations('Sessions');
  const {session} = useStoreSession();
  const router = useRouter();
  const signedIn = session.status === 'authenticated';
  const ownList = signedIn && list?.owner === session.user.id ? list : null;

  return <article className="account-profile cabinet-profile cabinet-sessions"><h1 className={signedIn ? 'sr-only' : 'text-page-title'}>{t('title')}</h1>
    {signedIn && <AccountNavigation current="sessions" />}
    {ownList ? <SessionList key={ownList.owner} list={ownList} locale={locale} />
      : <section className="profile-panel grid justify-items-start gap-3">
        {session.status === 'guest' ? <><p role="status">{t('signIn')}</p><AccountControl checkout /></>
          : <><p role="status">{t('loadFailed')}</p><Button icon="retry" variant="outline" onClick={() => router.refresh()}>{t('retry')}</Button></>}
      </section>}
  </article>;
}

function SessionList({list, locale}: {list: AccountSessionList; locale: StoreLocale}) {
  const t = useTranslations('Sessions');
  const {refresh} = useStoreSession();
  const auth = useTranslations('Auth');
  const toast = useToast();
  const router = useRouter();
  const [selected, setSelected] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [refreshing, startTransition] = useTransition();
  const [notice, setNotice] = useState<'ended' | 'gone' | 'failed' | null>(null);
  const locked = useRef(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const selectedRow = useRef<HTMLLIElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const date = new Intl.DateTimeFormat(locale, {dateStyle: 'medium', timeStyle: 'short', timeZone: storeTimeZone});
  useEffect(() => { if (selected) cancel.current?.focus(); }, [selected]);

  useEffect(() => {
    const sync = () => { if (document.visibilityState === 'visible') router.refresh(); };
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, [router]);

  async function end(id: string) {
    if (locked.current) return;
    locked.current = true;
    setSending(true);
    setNotice(null);
    try {
      const result = await authRequest('/end-account-session', locale, {id, owner: list.owner}) as {ended: boolean; signedOut: boolean};
      setSelected(null);
      if (result.signedOut) {
        await refresh(true);
        toast('info', auth('signedOut'));
      } else {
        setNotice(result.ended ? 'ended' : 'gone');
        toast(result.ended ? 'success' : 'info', t(result.ended ? 'ended' : 'gone'), 'inline');
        heading.current?.focus();
        startTransition(() => router.refresh());
      }
    } catch {
      setNotice('failed');
      toast('error', t('failed'), 'inline');
      // Also reconcile a sign-out whose successful response was lost.
      await refresh(true);
    } finally {
      locked.current = false;
      setSending(false);
    }
  }

  return <section className="profile-panel session-panel">
    <h2 ref={heading} tabIndex={-1}>{t('active')}</h2>
    <p className="profile-muted" role="status">{notice ? t(notice) : t('help')}</p>
    <ul className="session-list">{list.sessions.map(row => {
      const browser = row.browser ?? t('unknown');
      const device = row.platform ? t('device', {browser, platform: row.platform}) : browser;
      const Device = row.platform === 'Android' || row.platform === 'iOS' ? Smartphone : Monitor;
      return <li key={row.id}>
        <div className="session-device"><Device aria-hidden="true" size={20} /><strong>{device}</strong>
          {row.current && <span className="session-current">{t('current')}</span>}</div>
        <dl className="session-times">{([['started',row.started], ['expires',row.expires]] as const).map(([label,iso]) =>
          <div key={label}><dt>{t(label)}</dt><dd><time dateTime={iso}>{date.format(new Date(iso))}</time></dd></div>)}</dl>
        {selected === row.id ? <div className="session-confirm" onKeyDown={event => {
          if (event.key === 'Escape' && !sending) cancel.current?.click();
        }}><p>{t(row.current ? 'confirmCurrent' : 'confirmOther', {device})}</p>
          <div className="profile-actions"><Button ref={cancel} variant="cancel" disabled={sending} onClick={() => {
            setSelected(null); requestAnimationFrame(() => selectedRow.current?.querySelector<HTMLButtonElement>('.session-end')?.focus());
          }}>{t('cancel')}</Button>
          <Button icon="signOut" disabled={sending} aria-busy={sending} onClick={() => void end(row.id)}>{t(sending ? 'working' : 'end')}</Button></div></div>
          : <Button icon="signOut" className="session-end" variant="outline" disabled={sending || refreshing} aria-label={t('endWhich', {device})}
              onClick={event => {selectedRow.current = event.currentTarget.closest('li'); setNotice(null); setSelected(row.id);}}>{t('end')}</Button>}
      </li>;
    })}</ul>
  </section>;
}
