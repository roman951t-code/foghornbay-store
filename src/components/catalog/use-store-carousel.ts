'use client';

import {useCallback, useEffect, useSyncExternalStore, type KeyboardEvent} from 'react';
import useEmblaCarousel from 'embla-carousel-react';

export function useStoreCarousel({loop = false, startIndex = 0} = {}) {
  const [viewport, api] = useEmblaCarousel({
    align: 'start', slidesToScroll: 1, duration: 20, loop, startIndex,
    breakpoints: {'(prefers-reduced-motion: reduce)': {duration: 0}},
    // An inactive product tab has no layout. Measuring it would collapse its photo selection to the first snap.
    watchResize: instance => instance.rootNode().getBoundingClientRect().width > 0,
    watchDrag: (instance, event) => {
      const target = event.target;
      if (!(target instanceof Element)) return false;
      const root = instance.rootNode();
      const control = target.closest('button, input, select, a.card-control, [data-no-drag]');
      return (!control || control === root) && target.closest('[data-carousel]') === root.closest('[data-carousel]');
    }
  });
  useEffect(() => {
    if (!api) return;
    // Embla gives drag release its own momentum, independent of the button duration.
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const settleDrag = () => {
      if (reduced.matches) api.scrollTo(api.selectedScrollSnap(), true);
    };
    api.on('pointerUp', settleDrag);
    return () => { api.off('pointerUp', settleDrag); };
  }, [api]);
  const subscribe = useCallback((notify: () => void) => {
    api?.on('select', notify).on('reInit', notify);
    return () => { api?.off('select', notify).off('reInit', notify); };
  }, [api]);
  const selected = useSyncExternalStore(subscribe, () => api?.selectedScrollSnap() ?? startIndex, () => startIndex);
  const count = useSyncExternalStore(subscribe, () => api?.scrollSnapList().length ?? 0, () => 0);
  const step = useCallback((direction: -1 | 1) => {
    if (!api || count < 2) return;
    // Keep the direction across the seam, including carousels with just two photos.
    // Embla can fall back to finite snaps when there are too few slides to loop.
    if (direction === 1) {
      if (api.canScrollNext()) api.scrollNext();
      else api.scrollTo(0);
    } else {
      if (api.canScrollPrev()) api.scrollPrev();
      else api.scrollTo(count - 1);
    }
  }, [api, count]);
  const scrollTo = (index: number) => api?.scrollTo(index);
  const onKey = (event: KeyboardEvent<HTMLElement>) => handleCarouselKey(event, count, step, scrollTo);
  return {viewport, selected, count, step, onKey, scrollTo};
}

export function handleCarouselKey(event: KeyboardEvent<HTMLElement>, count: number,
  step: (direction: -1 | 1) => void, scrollTo: (index: number) => void) {
  if (count < 2 || !(event.target instanceof Element) ||
      event.target.closest('[data-carousel]') !== event.currentTarget ||
      event.target.closest('input, select, textarea') || event.altKey || event.ctrlKey || event.metaKey) return;
  switch (event.key) {
    case 'ArrowRight': step(1); break;
    case 'ArrowLeft': step(-1); break;
    case 'Home': scrollTo(0); break;
    case 'End': scrollTo(count - 1); break;
    default: return;
  }
  event.preventDefault();
  event.stopPropagation();
}
