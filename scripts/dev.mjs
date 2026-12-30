import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const next = fileURLToPath(new URL('../node_modules/next/dist/bin/next', import.meta.url));
const child = spawn(process.execPath, [next, 'dev', '--webpack', '--hostname', 'localhost', '--port', '3000', ...process.argv.slice(2)], {
  stdio: 'inherit', env: {...process.env, WATCHPACK_POLLING: process.env.WATCHPACK_POLLING ?? '1000'}
});
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', (code, signal) => { process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1); });
