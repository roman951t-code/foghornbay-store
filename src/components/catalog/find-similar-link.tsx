import {useTranslations} from 'next-intl';
import {buttonVariants} from '@/components/ui/button';
import {MdOutlineManageSearch} from '@/components/ui/store-icons';
import {Link} from '@/i18n/navigation';

export function FindSimilarLink({categoryHref = '/catalog', cardName}: {categoryHref?: string; cardName?: string}) {
  const t = useTranslations('ProductDetail');
  const label = t('findSimilar');
  const href = {pathname: categoryHref, query: {inStock: '1'}};
  const icon = <MdOutlineManageSearch className="size-5 shrink-0" aria-hidden="true" />;
  return cardName !== undefined ? (
    <Link href={href} prefetch={false} className="card-control card-similar-action" aria-label={label + ' · ' + cardName}>
      {icon}<span className="card-action-caption" aria-hidden="true">{label}</span>
    </Link>
  ) : (
    <Link href={href} className={buttonVariants({className: 'detail-purchase'})}>{icon}{label}</Link>
  );
}
