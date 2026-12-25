'use client';
import {useTranslations} from 'next-intl';
import {Link} from '@/i18n/navigation';
import {useStoreSession} from '@/components/auth/session-provider';
import {accountDestinations} from './account-destinations';
import './profile.css';

export function AccountNavigation({current}: {current: typeof accountDestinations[number]['id']}) {
  const t = useTranslations();
  const {session} = useStoreSession();
  return <nav className="profile-nav" aria-label={t('Profile.account')}>
    {accountDestinations.map(({id, href, label, icon: Icon}) => {
      const name = id === 'profile' && session.status === 'authenticated' ? session.user.name : '';
      return <Link key={id} href={href} aria-current={current === id ? 'page' : undefined}
        title={name || undefined}><Icon size={16} aria-hidden="true" /><span>{name || t(label)}</span></Link>;
    })}
  </nav>;
}
