'use client';

import {Children, useEffect, useId, useRef, useState, type ReactNode} from 'react';
import {ChevronLeft, ChevronRight, Pause, Play} from 'lucide-react';
import {useTranslations} from 'next-intl';
import {useStoreCarousel} from './catalog/use-store-carousel';
import {useAnimationPause} from './use-animation-pause';

// The widest layout shows three promotions. Mount later photos near the visible slides.
// Keep every heading, link and slide in the document, including before hydration.
export function LaterPromotionPhoto({children}: {children: ReactNode}) {
  const marker = useRef<HTMLSpanElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const slide = marker.current?.closest('.home-promo');
    if (!slide) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        observer.disconnect();
        setReady(true);
      }
    }, {root: slide.closest('.carousel-viewport'), rootMargin: '0px 40%'});
    observer.observe(slide);
    return () => observer.disconnect();
  }, []);
  return ready ? children : <span hidden ref={marker} />;
}

export function HomePromotions({children}: {children: ReactNode[]}) {
  const t = useTranslations('Home');
  const card = useTranslations('ProductCard');
  const {viewport, count, selected, step, onKey} = useStoreCarousel({loop: true});
  const [paused, rememberPause] = useAnimationPause('promotions');
  const [stopped, setStopped] = useState(() => typeof window === 'undefined' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [hidden, setHidden] = useState(() => typeof document === 'undefined' || document.hidden);
  const playing = !paused && !stopped;
  const [inView, setInView] = useState(false);
  const [hover, setHover] = useState(false);
  const section = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const viewportId = useId();

  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const stopIfNeeded = () => {if (reduced.matches) setStopped(true);};
    const updateVisibility = () => setHidden(document.hidden);
    reduced.addEventListener('change', stopIfNeeded);
    document.addEventListener('visibilitychange', updateVisibility);
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting));
    if (section.current) observer.observe(section.current);
    return () => {
      observer.disconnect();
      reduced.removeEventListener('change', stopIfNeeded);
      document.removeEventListener('visibilitychange', updateVisibility);
    };
  }, []);

  useEffect(() => {
    if (!playing || hidden || hover || !inView || count < 2) return;
    const timer = window.setInterval(() => step(1), 6500);
    return () => window.clearInterval(timer);
  }, [playing, hidden, hover, inView, count, step]);

  return <section ref={section} data-carousel="promotions" aria-label={t('promotions')} aria-roledescription={card('carousel')}
    className="product-carousel home-promotions"
    onKeyDown={event => {onKey(event); if (event.defaultPrevented) setStopped(true);}}
    onFocusCapture={event => {if (event.target !== toggle.current) setStopped(true);}}
    onPointerDown={event => {if (!toggle.current?.contains(event.target as Node)) setStopped(true);}}
    onPointerEnter={event => {if (event.pointerType === 'mouse') setHover(true);}} onPointerLeave={() => setHover(false)}>
    {count > 1 && <div className="home-promo-controls">
      <button ref={toggle} type="button" aria-controls={viewportId} aria-label={t(playing ? 'pause' : 'play')}
        onClick={() => {setStopped(false); rememberPause(playing);}}>{playing ? <Pause /> : <Play />}</button>
      <button type="button" aria-controls={viewportId} aria-label={t('previousPromo')} onClick={() => step(-1)}><ChevronLeft /></button>
      <button type="button" aria-controls={viewportId} aria-label={t('nextPromo')} onClick={() => step(1)}><ChevronRight /></button>
      <span className="sr-only" aria-live={playing ? 'off' : 'polite'}>{card('position', {current: selected + 1, count})}</span>
    </div>}
    <div id={viewportId} ref={viewport} className="carousel-viewport" tabIndex={count > 1 ? 0 : undefined}>
      <div className="carousel-track">
        {Children.map(children, child => <div className="home-promo-slide">{child}</div>)}
      </div>
    </div>
  </section>;
}
