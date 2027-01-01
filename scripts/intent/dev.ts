import {spawn} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {dayUTC, InferenceStop} from '../../src/server/catalog/intent/cloudflare';
import {directory, prepareDirectory, readAccess} from './local';

async function main() {
  await prepareDirectory();
  const config = await readAccess();
  const day = await readFile(join(directory, 'reviewed-day'), 'utf8').catch(() => '');
  if (!config || day !== dayUTC()) throw new InferenceStop('Review today’s free allocation and run search:index before local use.');
  const env = {...process.env, STORE_AI_SEARCH: 'cloudflare', STORE_AI_ACCOUNT_ID: config.account,
    STORE_AI_API_TOKEN: config.token, STORE_AI_CHECKED_UTC: day, STORE_AI_INDEX_DIRECTORY: directory};
  // CLI-only conditions must not change the Next.js runtime.
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--turbopack',
    '--hostname', 'localhost', '--port', '3000'], {stdio: 'inherit', env});
  child.on('error', () => {console.error('Local development startup failed.'); process.exitCode = 1;});
  child.on('exit', (code, signal) => {process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1);});
}

main().catch(error => {
  console.error(error instanceof InferenceStop ? error.message : 'Local startup stopped. Check access and the index.');
  process.exitCode = 1;
});
