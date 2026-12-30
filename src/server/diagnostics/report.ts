import 'server-only';
import {getContext} from '@netlify/functions';
import {deployment} from '@/env/runtime';
import {classify, type Kind} from './failure';
import {storeSignal} from './store-signal';
import {diagnosticsProfile} from './profile';

export function reportFailure(kind: Kind, routePath: string, error?: unknown) {
  try {
    if (process.env.NEXT_RUNTIME !== 'nodejs') return;
    const failure = classify(kind, routePath, error);
    if (!failure) return;
    storeSignal(failure);
    const profile = diagnosticsProfile(deployment, process.env.STORE_BUILD_COMMIT, process.env);
    if (!profile) return;
    const context = getContext();
    if (typeof context.waitUntil !== 'function') return;
    context.waitUntil(import('./deliver').then(({deliver}) => deliver(profile, failure, error)).catch(() => {}));
  } catch {
    // Missing hosted context or unreadable input. Keep diagnostics outside the response path.
  }
}
