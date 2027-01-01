// Injected only in a disposable browser context. No application bundle or telemetry changes.
type Shift = PerformanceEntry & {hadRecentInput: boolean; value: number; sources: {node: Node | null}[]};
type ImagePaint = PerformanceEntry & {element?: Element; intersectionRect?: DOMRect};
type Input = PerformanceEventTiming & {interactionId: number};
type Probe = {
  sessionEffect: number; lcp: number; element: string; image: number | null; cls: number;
  inputs: Input[]; dialog: number; content: number; shiftRegions: string[];
};

declare global {
  interface Window {deliveryProbe: Probe}
}

export function installDeliveryProbe() {
  const data: Probe = {sessionEffect: 0, lcp: 0, element: '', image: null, cls: 0, inputs: [], dialog: 0, content: 0, shiftRegions: []};
  window.deliveryProbe = data;
  performance.setResourceTimingBufferSize(2000);
  // SessionProvider opens this channel in a passive effect on both private and public documents.
  window.BroadcastChannel = new Proxy(window.BroadcastChannel, {
    construct(target, args) {
      if (args[0] === 'foghorn-session' && !data.sessionEffect) data.sessionEffect = performance.now();
      return Reflect.construct(target, args);
    }
  });
  new PerformanceObserver(list => {
    for (const item of list.getEntries() as ImagePaint[]) {
      const el = item.element;
      data.lcp = item.startTime;
      data.element = el?.closest('[data-product]') ? 'card-' + el.tagName :
        el?.closest('.detail-gallery') ? 'gallery-' + el.tagName :
        el?.closest('.home-promotions') ? 'promotion-' + el.tagName :
        el?.closest('nav') ? 'navigation-' + el.tagName :
        el?.closest('header') ? 'header-' + el.tagName : el?.tagName ?? 'unknown';
    }
  }).observe({type: 'largest-contentful-paint', buffered: true});
  // Count the largest cluster of shifts, with a 1 s gap and 5 s maximum window.
  let first = 0, previous = 0, score = 0;
  new PerformanceObserver(list => {
    for (const entry of list.getEntries() as Shift[]) {
      if (entry.hadRecentInput) continue;
      for (const {node} of entry.sources) {
        if (!(node instanceof Element)) continue;
        const region = node.closest('.checkout-summary') ? 'summary' : node.closest('header') ? 'header' :
          node.closest('main') ? 'main' : 'other';
        if (!data.shiftRegions.includes(region)) data.shiftRegions.push(region);
      }
      if (!score || entry.startTime - previous >= 1000 || entry.startTime - first >= 5000) {
        first = entry.startTime;
        score = 0;
      }
      previous = entry.startTime;
      score += entry.value;
      data.cls = Math.max(data.cls, score);
    }
  }).observe({type: 'layout-shift', buffered: true});

  // Opt main images into Element Timing before paint. Exclude header icons and offscreen slides.
  new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (!(node instanceof Element)) continue;
      for (const image of node instanceof HTMLImageElement ? [node] : node.querySelectorAll('img')) {
        if (image.closest('main')) image.setAttribute('elementtiming', 'store-media');
      }
    }
  }).observe(document, {childList: true, subtree: true});
  new PerformanceObserver(list => {
    for (const entry of list.getEntries() as ImagePaint[]) {
      const rect = entry.intersectionRect;
      if (rect?.width && rect.height && entry.element?.closest('main') && entry.startTime > 0) {
        data.image = Math.min(data.image ?? Infinity, entry.startTime);
      }
    }
  }).observe({type: 'element', buffered: true});

  for (const type of ['first-input', 'event']) {
    new PerformanceObserver(list => data.inputs.push(...list.getEntries() as Input[]))
      .observe({type, buffered: true, durationThreshold: 16} as PerformanceObserverInit);
  }
  // The only trusted input before collection is a tap or Enter on the header cart.
  document.addEventListener('click', event => {
    if (!event.isTrusted || !(event.target instanceof Element) || !event.target.closest('.header-cart')) return;
    const watch = {frame() {
      const dialog = document.querySelector('.cart-modal');
      if (dialog?.getClientRects().length) {
        data.dialog ||= performance.now();
        if (dialog.querySelector('[data-cart-line], [data-cart-empty]')) data.content = performance.now();
      }
      if (!data.content && performance.now() - event.timeStamp < 10000) requestAnimationFrame(() => watch.frame());
    }};
    requestAnimationFrame(() => watch.frame());
  }, true);
}

export function pageDelivery() {
  const {sessionEffect, lcp, element, image, cls, shiftRegions} = window.deliveryProbe;
  const doc = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
  const bytes = {document: doc.encodedBodySize, js: 0, css: 0, font: 0, image: 0, other: 0};
  const scripts: Record<string, number> = {};
  let cached = 0;
  let duplicateScripts = 0;
  for (const resource of performance.getEntriesByType('resource') as PerformanceResourceTiming[]) {
    const path = new URL(resource.name).pathname;
    const kind = path.endsWith('.js') ? 'js' : path.endsWith('.css') ? 'css' :
      path.endsWith('.woff2') ? 'font' : path === '/_next/image' || resource.initiatorType === 'img' ? 'image' : 'other';
    if (resource.transferSize === 0) {
      cached += resource.encodedBodySize;
      continue;
    }
    bytes[kind] += resource.encodedBodySize;
    if (kind === 'js') {
      const name = path.split('/').at(-1)!;
      if (Object.hasOwn(scripts, name)) duplicateScripts++;
      scripts[name] = resource.encodedBodySize;
    }
  }
  const inlineBytes = [...document.scripts].reduce((sum, script) =>
    sum + (script.src ? 0 : new TextEncoder().encode(script.textContent).length), 0);
  return {sessionEffect, lcp, element, image, cls, shiftRegions, bytes, cached, scripts, inlineBytes, duplicateScripts,
    ttfb: doc.responseStart, decodedDocument: doc.decodedBodySize};
}

export function cartDelivery() {
  const {inputs, dialog, content} = window.deliveryProbe;
  const first = inputs.find(e => e.entryType === 'first-input');
  if (!first || !content || !dialog) throw new Error('Missing trusted input or rendered cart');
  const interaction = Math.max(first.duration, ...inputs.filter(e => e.interactionId &&
    e.interactionId === first.interactionId).map(e => e.duration));
  return {interaction, dialog: dialog - first.startTime, content: content - first.startTime};
}
