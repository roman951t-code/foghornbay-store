import {writeFile} from 'node:fs/promises';
import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {cloudflare, dayUTC, InferenceStop} from '../../src/server/catalog/intent/cloudflare';
import {accessFile, directory, prepareDirectory, readAccess} from './local';

async function hidden(label: string) {
  const terminal = createInterface({input: process.stdin, terminal: true, output: new Writable({
    write(_chunk, _encoding, done) {done();}
  })});
  const cancel = new AbortController();
  terminal.on('SIGINT', () => cancel.abort());
  try {
    console.log(label + ' (hidden). Paste and press Return.');
    const raw = (await terminal.question('', {signal: cancel.signal})).trim();
    return raw.startsWith('\x1b[200~') && raw.endsWith('\x1b[201~') ? raw.slice(6, -6).trim() : raw;
  } finally {
    terminal.close();
    process.stdin.pause();
  }
}

async function main() {
  const save = process.argv[2] === '--save';
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.argv.length !== (save ? 3 : 2)) {
    throw new InferenceStop('Use an interactive terminal. Only --save is supported.');
  }
  await prepareDirectory();
  const existing = await readAccess(true);
  if (existing && save) throw new InferenceStop('Local access already exists. Use search:connect without --save to check it.');
  console.log('Workers Free only. One BGE-M3 request with two public demo phrases. No customer data.');
  if (save) console.log('After success, store access in an ignored owner-only file for local search.');
  const config = existing ?? {account: await hidden('Account ID'), token: await hidden('Workers AI API token')};
  const encode = cloudflare(config, directory, dayUTC());
  const vectors = await encode(['Rill USB podcast microphone', 'Record a podcast'], AbortSignal.timeout(15000));
  if (vectors[0].every((value, i) => value === vectors[1][i])) throw new InferenceStop('Identical vectors. Check the model.');
  if (save) await writeFile(accessFile, JSON.stringify(config), {flag: 'wx', mode: 0o600});
  console.log('PASSED. Cloudflare BGE-M3 returned two distinct 1024-dimensional vectors.' +
    (save ? ' Local access saved.' : '') + ' No catalog indexing or deployment.');
}

main().catch(error => {
  console.error(error instanceof InferenceStop ? error.message : 'Connection stopped. Check local access, network and timeout. Details hidden.');
  process.exitCode = 1;
});
