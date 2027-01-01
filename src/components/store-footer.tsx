import {getTranslations} from 'next-intl/server';
import {StoreNavigation} from '@/app/_components/store-navigation';
import {foghornHomeHref} from '@/lib/store-contact';
import {ContactLinks} from './contact-links';

export async function StoreFooter() {
  const t = await getTranslations('Store');
  return <footer className="store-chrome mt-[calc(2*var(--store-content-gap))] border-t border-white/20">
    <div className="store-content mx-auto w-full max-w-(--store-max-width) pt-4 lg:pt-8">
      <div className="footer-directory grid gap-2 md:grid-cols-[2fr_3fr] md:gap-6 lg:grid-cols-[minmax(12rem,1fr)_2fr] lg:gap-8">
        <div>
          <p className="text-lead font-semibold">FOGHORNBAY</p>
          <p className="mt-1 max-w-sm text-sm leading-normal lg:mt-2 lg:leading-relaxed text-muted-foreground">{t('demoNotice')}</p>
        </div>
        <StoreNavigation />
      </div>
      <div className="footer-base mt-2 border-t border-white/25 md:mt-3 lg:mt-6">
        <span>© 2026 FOGHORNBAY</span>
        <ContactLinks className="footer-contacts" />
        <span>{t('credit')} <a href={foghornHomeHref} target="_blank" rel="noopener noreferrer">Foghorn</a></span>
      </div>
    </div>
  </footer>;
}
