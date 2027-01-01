'use client';

import {StorefrontImage} from '@/components/ui/store-image';
import {FiMenu} from '@/components/ui/store-icons';
import {useTranslations} from 'next-intl';
import {useState, type ReactNode} from 'react';
import {Link, usePathname} from '@/i18n/navigation';
import {DeleteAccount} from './auth/delete-account';
import {AccountControl} from './auth/account-control';
import {useStoreSession} from './auth/session-provider';
import {ContactLinks} from './contact-links';
import {CatalogDialog} from './catalog-dialog';
import {SidebarAccount} from './sidebar-account';
import {Button} from './ui/button';
import {Dialog, DialogClose, DialogContent, DialogTrigger} from './ui/dialog';

export function StoreSidebar({children}: {children: ReactNode}) {
  return <SidebarDrawer key={usePathname()}>{children}</SidebarDrawer>;
}

function SidebarDrawer({children}: {children: ReactNode}) {
  const store = useTranslations('Store');
  const t = useTranslations('Sidebar');
  const {session} = useStoreSession();
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild>
      <Button variant="icon" className="border-0" aria-label={store('menu')}><FiMenu className="size-5" aria-hidden="true" /></Button>
    </DialogTrigger>
    <DialogContent placement="start" title={store('menu')} closeLabel={store('close')} className="store-sidebar" bodyClassName="sidebar-body"
      footer={<>{session.status === 'authenticated' && <div className="sidebar-account-footer">
        <DeleteAccount key={session.user.id} owner={session.user.id} onDeleted={() => setOpen(false)} />
      </div>}<ContactLinks className="store-chrome sidebar-contacts" /></>} headerContent={<DialogClose asChild><Link href="/" aria-label={store('brandHome')} className="sidebar-brand">
        <StorefrontImage src="/brand/foghornbay-wordmark.png" alt="" width={380} height={83} />
      </Link></DialogClose>}>
      <CatalogDialog label={t('catalog')} className="sidebar-action w-full" />
      {session.status === 'authenticated' ? <SidebarAccount key={session.user.id} name={session.user.name} onSignOut={() => setOpen(false)} /> :
      <div className={session.status === 'guest' ? 'sidebar-guest' : undefined}>
        <AccountControl inMenu />
        {session.status === 'guest' && <p>{t('signInHelp')}</p>}
      </div>}
      {children}
    </DialogContent>
  </Dialog>;
}
