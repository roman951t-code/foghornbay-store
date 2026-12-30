'use client';

import {FiHeart} from '@/components/ui/store-icons';
import {useTranslations} from 'next-intl';
import {Link, usePathname} from '@/i18n/navigation';
import {useWishlist} from './catalog/wishlist-provider';
import {buttonVariants} from './ui/button';

export function HeaderWishlist() {
  const t = useTranslations('Store');
  const pathname = usePathname();
  const {membership} = useWishlist();
  const count = typeof membership === 'string' ? null : membership.size;
  const label = count === null ? t('wishlist') : t('wishlistCount', {count});
  return <Link href="/wishlist" title={label} aria-current={pathname === '/wishlist' ? 'page' : undefined}
    className={buttonVariants({variant: 'icon', className: 'header-wish relative shrink-0 border-0'})}>
    <FiHeart aria-hidden="true" className="size-control-icon" />
    {count !== null && count > 0 && <span aria-hidden="true"
      className="pointer-events-none absolute end-0.5 top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-caption leading-none font-semibold tabular-nums text-primary-foreground">
      {count > 99 ? '99+' : count}
    </span>}
    <span aria-live="polite" aria-atomic="true" className="sr-only">{label}</span>
  </Link>;
}
