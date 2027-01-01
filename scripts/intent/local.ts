import {execFileSync} from 'node:child_process';
import {lstat, mkdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {credentials, InferenceStop} from '../../src/server/catalog/intent/cloudflare';

export const directory = join(process.cwd(), '.local', 'sf099-bge');
export const accessFile = join(directory, 'access.json');

export async function prepareDirectory() {
  if (process.platform === 'win32' || process.env.CI || process.env.NETLIFY || process.env.STORE_ENV ||
      process.env.NODE_DEBUG || process.env.DEBUG || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new InferenceStop('Use a local POSIX checkout without hosted, CI or debugging settings.');
  }
  process.umask(0o077);
  execFileSync('git', ['check-ignore', '--quiet', accessFile], {stdio: 'pipe'});
  if (execFileSync('git', ['ls-files', '--', directory], {encoding: 'utf8'}).trim()) throw new InferenceStop('Expected an ignored directory.');
  await mkdir('.local', {recursive: true, mode: 0o700});
  const parent = await lstat('.local');
  if (!parent.isDirectory() || parent.uid !== process.getuid!() || parent.mode & 0o022) throw new InferenceStop('Unsafe local directory.');
  await mkdir(directory, {recursive: true, mode: 0o700});
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid!() || info.mode & 0o077) throw new InferenceStop('Expected a private index directory.');
}

export async function readAccess(optional = false) {
  try {
    const info = await lstat(accessFile);
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid!() || (info.mode & 0o777) !== 0o600) {
      throw new InferenceStop('Expected owner-only Cloudflare access.');
    }
    return credentials.parse(JSON.parse(await readFile(accessFile, 'utf8')));
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new InferenceStop('Check local access. Use search:connect -- --save before indexing.');
  }
}
