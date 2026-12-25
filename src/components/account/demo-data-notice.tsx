import {useTranslations} from 'next-intl';
import {Link} from '@/i18n/navigation';

export function DemoDataNotice({area}: {area: 'checkout' | 'profile' | 'address'}) {
  const t = useTranslations('DemoData');
  return <p role="note" className="demo-data-notice" id={`demo-data-${area}`}>
    <strong>{t(area)}</strong>{' '}
    {area !== 'address' && <>{t(area === 'checkout' ? 'draft' : 'history')}{' '}</>}
    <Link href="/privacy-policy" target="_blank" rel="noopener noreferrer">{t('policy')}</Link>
  </p>;
}
