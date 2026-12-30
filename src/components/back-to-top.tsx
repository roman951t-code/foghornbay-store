'use client';

import {ArrowUp} from 'lucide-react';
import {useTranslations} from 'next-intl';
import {useSyncExternalStore} from 'react';

function subscribe(onChange: () => void) {
  window.addEventListener('scroll', onChange, {passive: true});
  window.addEventListener('resize', onChange);
  return () => {
    window.removeEventListener('scroll', onChange);
    window.removeEventListener('resize', onChange);
  };
}

function returnToTop() {
  document.getElementById('store-header')?.focus({preventScroll: true});
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  window.scrollTo({top: 0, behavior: reduced ? 'instant' : 'smooth'});
}

export function BackToTop() {
  const t = useTranslations('Store');
  const visible = useSyncExternalStore(subscribe, () => window.scrollY > 640, () => false);
  return <button type="button" className="back-to-top" disabled={!visible}
    aria-label={t('backToTop')} onClick={returnToTop}>
    <ArrowUp size={20} aria-hidden />
  </button>;
}
