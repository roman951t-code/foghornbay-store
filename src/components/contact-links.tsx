import {AiFillInstagram, FaFacebookSquare, FaTelegramPlane, FaViber, GrMail} from '@/components/ui/store-icons';
import {useTranslations} from 'next-intl';
import {cn} from '@/lib/utils';
import {contactHref} from '@/lib/store-contact';

export function ContactLinks({className}: {className: string}) {
  const t = useTranslations('Sidebar');
  return <nav className={cn('contact-links', className)} aria-label={t('contacts')}>
    <a href="https://www.facebook.com" target="_blank" rel="noopener noreferrer" aria-label="Facebook" title="Facebook">
      <FaFacebookSquare aria-hidden="true" />
    </a>
    <a href="https://www.instagram.com" target="_blank" rel="noopener noreferrer" aria-label="Instagram" title="Instagram"><AiFillInstagram aria-hidden="true" /></a>
    <a href="https://www.viber.com" target="_blank" rel="noopener noreferrer" aria-label="Viber" title="Viber"><FaViber aria-hidden="true" /></a>
    <a href="https://www.telegram.org" target="_blank" rel="noopener noreferrer" aria-label="Telegram" title="Telegram"><FaTelegramPlane aria-hidden="true" /></a>
    <a href={contactHref} aria-label={t('email')} title={t('email')}><GrMail aria-hidden="true" /></a>
  </nav>;
}
