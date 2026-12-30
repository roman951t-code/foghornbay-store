import {statSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {parseClientEnv, parseServerEnv} from '../src/env/schema';
import {loadProjectEnv} from './lib/load-env.mjs';
import {checkWindowsEnvFile} from './lib/windows-env-file.mjs';
import {assertLocalDatabase} from './lib/database-target.mjs';

try {
  loadProjectEnv();
  parseServerEnv(process.env);
  parseClientEnv({NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL});
  assertLocalDatabase(process.env.DATABASE_URL, 'dev');
  assertLocalDatabase(process.env.TEST_DATABASE_URL, 'test');
  if (process.platform === 'win32') {
    checkWindowsEnvFile(process.cwd());
  } else if ((statSync('.env.local').mode & 0o777) !== 0o600) {
    throw new Error('.env.local must have mode 600.');
  }
  execFileSync('git', ['check-ignore', '--quiet', '.env.local']);
  const tracked = execFileSync('git', ['ls-files', '--', '.env.local'], {encoding: 'utf8'});
  if (tracked.trim()) throw new Error('.env.local is tracked by Git.');
  console.log('PASSED: environment validation, isolated database targets, private file permissions and Git exclusion. Values hidden.');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Environment validation failed.');
  process.exitCode = 1;
}
