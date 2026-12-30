import {randomBytes} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createWindowsEnvFile} from './lib/windows-env-file.mjs';

// Resolve next to this project's scripts, not an arbitrary shell directory.
const example = new URL('../.env.example', import.meta.url);
const destination = new URL('../.env.local', import.meta.url);
const dbPassword = randomBytes(24).toString('hex');
const testPassword = randomBytes(24).toString('hex');
const values = {
  BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
  POSTGRES_PASSWORD: dbPassword,
  TEST_POSTGRES_PASSWORD: testPassword,
  DATABASE_URL: `postgresql://store_app:${dbPassword}@127.0.0.1:56432/store_fullstack?schema=public`,
  TEST_DATABASE_URL: `postgresql://store_test:${testPassword}@127.0.0.1:56433/store_fullstack_test?schema=public`,
};
const contents = readFileSync(example, 'utf8').split('\n').map(line => {
  const key = line.split('=', 1)[0];
  return Object.hasOwn(values, key) ? `${key}=${values[key]}` : line;
}).join('\n');

try {
  const root = fileURLToPath(new URL('../', import.meta.url));
  execFileSync('git', ['check-ignore', '--quiet', '.env.local'], {cwd: root, stdio: 'pipe'});
  if (execFileSync('git', ['ls-files', '--', '.env.local'], {cwd: root, encoding: 'utf8'}).trim()) {
    throw new Error('Local environment must not be tracked.');
  }
  if (process.platform === 'win32') {
    createWindowsEnvFile(root, contents);
  } else {
    writeFileSync(destination, contents, {flag: 'wx', mode: 0o600});
  }
  console.log('Created .env.local with local database/auth secrets. Provider credentials remain empty.');
} catch (error) {
  if (error.code === 'EEXIST') {
    console.error('Refused to overwrite existing .env.local. Keep its current credentials.');
    process.exitCode = 1;
  } else {
    console.error(`Could not create local configuration: ${error.code ?? 'unknown error'}`);
    process.exitCode = 1;
  }
}
