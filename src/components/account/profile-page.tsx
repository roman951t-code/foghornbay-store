'use client';

import {useToast} from '@/components/ui/toast';
import {useEffect, useRef, useState, type FormEvent} from 'react';
import {useTranslations} from 'next-intl';
import {IoMailOutline, IoMdPhonePortrait} from '@/components/ui/store-icons';
import {AccountControl} from '@/components/auth/account-control';
import {useStoreSession} from '@/components/auth/session-provider';
import {ButtonIcon, Button, buttonVariants} from '@/components/ui/button';
import {Spinner} from '@/components/ui/loading';
import {saveProfile} from '@/app/actions/profile';
import {useRouter} from '@/i18n/navigation';
import {addressSummary, blankAddress, type AddressFields as Address,
  type Names, type Profile, type ProfileEdit, type ProfileResult, type SavedAddress} from '@/lib/profile';
import {ProfileContacts} from './profile-contacts';
import {AddressFields} from './address-fields';
import {DemoDataNotice} from './demo-data-notice';
import '../checkout/checkout.css';
import {AccountNavigation} from './account-navigation';

type Editor = {id: string; revision?: string; fields: Address; hasOthers?: boolean};

export function ProfilePage({profile, countries}: {profile: Profile | null; countries: Record<string, string>}) {
  const t = useTranslations('Profile');
  const {session} = useStoreSession();
  const own = session.status === 'authenticated' && session.user.id === profile?.owner;
  return <article className="account-profile cabinet-profile"><h1 className={own ? 'sr-only' : 'checkout-title'}>{t('title')}</h1>
    {own && profile ? <ProfileEditor key={profile.owner} initial={profile} countries={countries} /> :
      <section className="profile-panel"><p className="mb-4">{t('signIn')}</p><AccountControl checkout /></section>}</article>;
}

function ProfileEditor({initial, countries}: {initial: Profile; countries: Record<string, string>}) {
  const t = useTranslations('Profile');
  const c = useTranslations('Checkout');
  const toast = useToast();
  const router = useRouter();
  const {refresh} = useStoreSession();
  const [profile, setProfile] = useState(initial);
  const [previous, setPrevious] = useState(initial);
  if (previous !== initial) { setPrevious(initial); setProfile(initial); }
  const [draft, setDraft] = useState<{names: Names; revision: string} | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [remove, setRemove] = useState<SavedAddress | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<ProfileResult['status'] | 'invalidName' | 'invalidAddress' | 'invalidMethod' | null>(null);
  const lock = useRef(false);
  const active = useRef(false);
  const addressForm = useRef<HTMLFormElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {active.current = true; return () => {active.current = false;};}, []);
  useEffect(() => {if (remove) keepButton.current?.focus();}, [remove]);
  function resetAddress() {
    addressForm.current?.reset();
    setEditor(null); setRemove(null);
    requestAnimationFrame(() => addressForm.current?.querySelector('select')?.focus({preventScroll: true}));
  }
  async function submit(edit: ProfileEdit) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setFeedback(null);
    try {
      const result = await saveProfile(profile.owner, edit);
      if (!active.current) return;
      const feedback = result.status !== 'invalid' ? result.status :
        edit.kind === 'names' ? 'invalidName' : edit.kind === 'notification' ? 'invalidMethod' : 'invalidAddress';
      setFeedback(feedback);
      const notice = result.status === 'saved' && edit.kind === 'notification' ? t('methodSaved') : t(feedback);
      toast(result.status === 'saved' ? 'success' : result.status === 'failed' ? 'error' : 'warning', notice, 'inline');
      if (result.status === 'saved') {
        setProfile(result.profile);
        if (edit.kind === 'names') { setDraft(null); await refresh(true); }
        else if (edit.kind !== 'notification') resetAddress();
      } else if (result.status === 'sessionChanged') await refresh(true);
    } catch { if (active.current) {setFeedback('failed'); toast('error', t('failed'), 'inline');} }
    finally {lock.current = false; if (active.current) setBusy(false);}
  }
  const address = editor ?? profile.address;
  const names = draft?.names ?? profile.names;
  function submitAddress(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!address || remove) return;
    const {id, revision, fields} = address;
    void submit(revision ? {kind: 'update', id, revision, fields, replaceOthers: new FormData(event.currentTarget).has('replaceOthers')}
      : {kind: 'create', id, fields});
  }
  return <>
    <AccountNavigation current="profile" />
    <form className="profile-panel" onSubmit={event => {
      event.preventDefault(); if (draft) void submit({kind: 'names', ...draft});
    }}>
      <h2 className="sr-only">{t('personal')}</h2>
      <DemoDataNotice area="profile" />
      <fieldset disabled={busy} className="profile-names" aria-describedby="demo-data-profile">
        {(['given','family','middle'] as const).map((key,i) => <label key={key} className="checkout-field">
          <span>{c(key)}{key !== 'middle' && <span className="profile-required" aria-hidden="true"> *</span>}</span>
          <input autoComplete={['given-name','family-name','additional-name'][i]} name={key} required={key !== 'middle'}
            maxLength={200} value={names[key]} onChange={event => {
              setFeedback(null); setDraft({revision: draft?.revision ?? profile.revision, names: {...names,[key]: event.target.value}});
            }} /></label>)}
        <div className="profile-actions"><Button icon="save" type="submit" variant="outline" disabled={!draft}>{t('save')}</Button></div>
      </fieldset>
    </form>
    <ProfileContacts profile={profile} disabled={busy} onSaved={next => {
      setFeedback(null); setProfile(next); void refresh(true);
    }} />
    <form className="profile-panel profile-notification" onSubmit={event => {
      event.preventDefault();
      const method = new FormData(event.currentTarget).get('notificationMethod');
      if (method === 'email' || method === 'phone') void submit({kind: 'notification', method});
    }}>
      <fieldset disabled={busy}>
        <legend>{t('notification')}</legend>
        <div key={JSON.stringify([profile.notificationMethod, !!profile.contacts.email, !!profile.contacts.phone])}>
          {(['email', 'phone'] as const).map(method => {
            const Icon = method === 'email' ? IoMailOutline : IoMdPhonePortrait;
            return <label key={method}>
              <Icon aria-hidden="true" size={24} />{method === 'email' ? c('email') : t('mobile')}
              <input className="choice-radio" type="radio" name="notificationMethod" value={method} required
                defaultChecked={method === profile.notificationMethod} disabled={!profile.contacts[method]} />
            </label>;
          })}
        </div>
        <Button icon="save" type="submit" variant="outline" disabled={!profile.notificationMethod}>{t('saveMethod')}</Button>
      </fieldset>
    </form>
    <form className="profile-panel profile-address-form" ref={addressForm} onSubmit={submitAddress}>
      <h2>{t('deliveryAddress')}</h2>
      <DemoDataNotice area="address" />
      <fieldset disabled={busy || !!remove} aria-describedby="demo-data-address">
        <AddressFields hasOthers={address?.hasOthers} fields={address?.fields ?? blankAddress} countries={countries} update={patch => {
          setFeedback(null);
          const current = address ?? {id: crypto.randomUUID(), fields: blankAddress};
          setEditor({...current, fields: {...current.fields, ...patch}});
        }} />
        {!remove && <div className="profile-actions">
          {profile.address && <Button icon="delete" ref={deleteButton} variant="outline" onClick={() => {
            setFeedback(null); setRemove(profile.address);
          }}>{t('delete')}</Button>}
          {editor && <Button variant="cancel" onClick={() => {setFeedback(null); resetAddress();}}>{t('cancel')}</Button>}
          <Button icon={address?.revision ? 'save' : 'add'} type="submit" variant="outline" disabled={!editor && !address?.hasOthers}>{t(address?.revision ? 'save' : 'add')}</Button>
        </div>}
      </fieldset>
      {remove && <div className="profile-confirm"><p>{remove.hasOthers ? t('confirmDeleteAll') :
        t('confirmDelete', {address: addressSummary(remove.fields, countries)})}</p>
        <div className="profile-actions"><Button ref={keepButton} variant="cancel" disabled={busy} onClick={() => {
          setRemove(null); requestAnimationFrame(() => deleteButton.current?.focus());
        }}>{t('cancel')}</Button>
          <Button icon="delete" disabled={busy} onClick={() => void submit({kind: 'delete', id: remove.id, revision: remove.revision,
            replaceOthers: remove.hasOthers})}>{t('delete')}</Button></div></div>}
    </form>
    <div role="status" aria-live="polite" className="profile-feedback">{busy ? <><Spinner />{t('saving')}</> : feedback && t(feedback)}
      {feedback === 'changed' && <button type="button" className={buttonVariants({variant:'outline'})} onClick={() => {
        setFeedback(null); setDraft(null); resetAddress(); router.refresh();
      }}><ButtonIcon action="retry" />{t('reload')}</button>}</div>
  </>;
}
