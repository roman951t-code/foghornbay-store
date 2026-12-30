import {config} from 'zod/v4/core';

// Use the interpreter before any browser schemas initialize under the document CSP.
config({jitless: true});

export function onRouterTransitionStart(url: string) {
  const next = new URL(url, window.location.href);
  const samePage = next.pathname === location.pathname &&
    next.searchParams.toString() === new URLSearchParams(location.search).toString();
  window.dispatchEvent(new Event(samePage ? 'store:navigation-cancel' : 'store:navigation-start'));
}
