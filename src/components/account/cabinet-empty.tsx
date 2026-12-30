import type {ReactNode} from 'react';
import {accountDestinations} from './account-destinations';

type Tab = Exclude<typeof accountDestinations[number]['id'], 'profile' | 'sessions'>;

export function CabinetEmpty({tab, title, children}: {tab: Tab; title: string; children?: ReactNode}) {
  const {icon: Icon} = accountDestinations.find(item => item.id === tab)!;
  const heading = tab + '-empty';
  return <section aria-labelledby={heading} className="cabinet-empty mx-auto grid max-w-xl justify-items-center gap-4 py-16 text-center text-balance">
    <Icon aria-hidden="true" size={40} className="text-muted-foreground"
      {...(tab === 'viewed' || tab === 'wishlist' ? {strokeWidth: 1.4} : {})} />
    <h2 id={heading} className="text-base font-medium" aria-live="polite">{title}</h2>
    {children}
  </section>;
}
