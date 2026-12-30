'use client';

import {useRef, useSyncExternalStore, type KeyboardEvent, type ReactNode} from 'react';
import {useTranslations} from 'next-intl';
import {FiInfo, FiList, FiMessageSquare} from '@/components/ui/store-icons';

const tabs = ['about', 'specifications', 'reviews'] as const;
const icons = {about: FiInfo, specifications: FiList, reviews: FiMessageSquare};
type Tab = (typeof tabs)[number];
function currentTab(): Tab {
  return tabs.find(tab => '#' + tab === window.location.hash) ?? 'about';
}
function subscribe(notify: () => void) {
  window.addEventListener('hashchange', notify);
  window.addEventListener('popstate', notify);
  return () => {window.removeEventListener('hashchange', notify); window.removeEventListener('popstate', notify);};
}
export function ProductTabs({panels}: {panels: Record<Tab, ReactNode>}) {
  const t = useTranslations('ProductDetail');
  const selected = useSyncExternalStore(subscribe, currentTab, () => 'about' as const);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  function choose(tab: Tab) {
    if (currentTab() === tab) return;
    const url = new URL(window.location.href);
    url.hash = tab;
    window.history.pushState(null, '', url);
    window.dispatchEvent(new Event('hashchange'));
  }
  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case 'ArrowRight': next = (index + 1) % tabs.length; break;
      case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
      case 'Home': next = 0; break;
      case 'End': next = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    choose(tabs[next]); buttons.current[next]?.focus();
  }
  return <section className="detail-tabs-section">
    <div role="tablist" aria-label={t('details')} className="product-tabs">
      {tabs.map((tab, i) => {
        const Icon = icons[tab];
        return <button key={tab} type="button" role="tab" id={'tab-' + tab} aria-controls={tab}
        aria-selected={selected === tab} tabIndex={selected === tab ? 0 : -1} ref={node => {buttons.current[i] = node;}}
        onClick={() => choose(tab)} onKeyDown={event => navigate(event, i)}>
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        {tab === 'reviews' ? t(tab) : <>
          <span className="tab-full">{t(tab)}</span>
          <span className="tab-compact">{t(tab === 'about' ? 'shortAbout' : 'shortSpecifications')}</span>
        </>}</button>;
      })}
    </div>
    {tabs.map(tab => <div key={tab} role="tabpanel" id={tab} aria-labelledby={'tab-' + tab} tabIndex={0}
      hidden={tab !== selected} className="detail-tab-panel">{panels[tab]}</div>)}
  </section>;
}
