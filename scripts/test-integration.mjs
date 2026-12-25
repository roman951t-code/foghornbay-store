import {randomBytes} from 'node:crypto';
import {loadProjectEnv} from './lib/load-env.mjs';
import {assertLocalDatabase} from './lib/database-target.mjs';
import {runNode} from './lib/run-command.mjs';

try {
  loadProjectEnv();
  const url = assertLocalDatabase(process.env.TEST_DATABASE_URL, 'test');
  // Allowlist instead of copying process.env: real Google/Resend secrets never enter tests.
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    CI: process.env.CI,
    NODE_ENV: 'test',
    DATABASE_URL: url,
    TEST_DATABASE_URL: url,
    BETTER_AUTH_URL: 'http://localhost:3000',
    BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
    EMAIL_PROVIDER: 'test',
    NEXT_TELEMETRY_DISABLED: '1'
  };
  const migration = runNode('node_modules/prisma/build/index.js', ['migrate', 'deploy'], env);
  process.exitCode = migration || runNode('node_modules/vitest/vitest.mjs', ['run'], env);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
