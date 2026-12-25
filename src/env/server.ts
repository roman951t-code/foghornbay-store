import 'server-only';
import {PHASE_PRODUCTION_BUILD} from 'next/constants';
import {parseServerEnv, type ServerEnv} from './schema';
import {deployment} from './runtime';

let cached: ServerEnv | undefined;

// Lazy validation keeps static builds independent of local provider credentials.
export function getServerEnv(): ServerEnv {
  return cached ??= parseServerEnv(process.env);
}

export function hasBuildDatabase() {
  // Hosted builds generate article pages on demand, without prerendering against a shared database.
  return !deployment && Boolean(process.env.DATABASE_URL);
}

export function isHostedBuild() {
  return Boolean(deployment) && process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD;
}
