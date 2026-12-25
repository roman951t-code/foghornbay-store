'use client';

import {useCallback, useId, type ReactNode} from 'react';
import {useStoreCarousel} from './use-store-carousel';
import {ChevronLeft, ChevronRight} from 'lucide-react';
import {useTranslations} from 'next-intl';

type CarouselProps = {children: ReactNode[]} & (
  {mode: 'photos'; label: string; onPhotoIntent: () => void; heading?: never} | {mode: 'rail'; heading: ReactNode; label?: never; onPhotoIntent?: never}
);

export function Carousel({mode, label, heading, children, onPhotoIntent}: CarouselProps) {
  const t = useTranslations('ProductCard');
  const viewportId = useId();
  const {viewport, selected, count, step, onKey} = useStoreCarousel({loop: true});
  // Keep the server-rendered slide boxes in place. Measure each nested gallery only
  // when its row approaches the screen, including focus jumps to a distant card.
  const photoViewport = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const start = () => {
      observer.disconnect();
      node.removeEventListener('focus', start);
      viewport(node);
    };
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) start();
    }, {rootMargin: '480px 0px'});
    observer.observe(node.closest('.rail') ?? node);
    node.addEventListener('focus', start, {once: true});
    return () => {
      observer.disconnect();
      node.removeEventListener('focus', start);
      viewport(null);
    };
  }, [viewport]);
  const controls = count > 1 && <div className="carousel-controls" onPointerEnter={onPhotoIntent}>
    <button type="button" className="card-control" aria-controls={viewportId} aria-label={t(mode === 'photos' ? 'previousPhoto' : 'previousProduct')}
      onClick={() => step(-1)}><ChevronLeft aria-hidden="true" /></button>
    <span className="sr-only" aria-live="polite" aria-atomic="true">
      {t('position', {current: selected + 1, count})}</span>
    <button type="button" className="card-control" aria-controls={viewportId} aria-label={t(mode === 'photos' ? 'nextPhoto' : 'nextProduct')}
      onClick={() => step(1)}><ChevronRight aria-hidden="true" /></button>
  </div>;
  // ProductRail owns the named section. Only standalone photo groups need a second label.
  const photoGroup = mode === 'photos' ? {role: 'group', 'aria-label': label, 'aria-roledescription': t('carousel')} : {};
  return <div data-carousel={mode} className={'product-carousel ' + mode} {...photoGroup} onKeyDown={onKey}
    onPointerDownCapture={onPhotoIntent} onFocusCapture={onPhotoIntent}>
    {heading && <div className="rail-heading">{heading}{controls}</div>}
    <div ref={mode === 'photos' ? photoViewport : viewport} id={viewportId} className="carousel-viewport"
      tabIndex={mode === 'photos' || count > 1 ? 0 : undefined}>
      <div className="carousel-track">{children}</div>
    </div>
    {!heading && controls}
  </div>;
}
