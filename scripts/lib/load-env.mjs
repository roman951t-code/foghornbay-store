import nextEnv from '@next/env';

export function loadProjectEnv() {
  // Test subprocesses receive a deliberately isolated environment from the runner.
  if (process.env.NODE_ENV !== 'test' && process.env.CI !== 'true') {
    nextEnv.loadEnvConfig(process.cwd(), true);
  }
}
