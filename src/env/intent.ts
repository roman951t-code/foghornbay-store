import 'server-only';
import {deployment} from '@/env/runtime';

export function productionAccess() {
  if (deployment?.stage !== 'production' || process.env.NODE_ENV !== 'production' || process.env.CI ||
      process.env.STORE_AI_SEARCH !== 'cloudflare') return null;
  const match = /^([a-f0-9]{32}):([A-Za-z0-9_.-]{30,256})$/i.exec(process.env.STORE_AI_ACCESS ?? '');
  return match ? {account: match[1], token: match[2]} : null;
}

export function intentMode() {
  if (productionAccess()) return 'cloudflare';
  if (deployment || process.env.NODE_ENV !== 'development') return null;
  const mode = process.env.STORE_AI_SEARCH;
  return mode === 'fixture' || mode === 'cloudflare' ? mode : null;
}
