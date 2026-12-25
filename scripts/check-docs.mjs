import {readFileSync, existsSync, statSync} from 'node:fs';
import {resolve, dirname, extname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {parseEnv} from 'node:util';

const failures = [];
const files = [...new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {encoding: 'utf8'}).split('\0').filter(Boolean))];
const docs = files.filter(file => extname(file) === '.md');
for (const file of docs) {
  const contents = readFileSync(file, 'utf8');
  for (const match of contents.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const target = match[1].split('#')[0];
    if (!target || /^[a-z]+:/i.test(target)) continue;
    if (!existsSync(resolve(dirname(file), decodeURIComponent(target)))) failures.push(`${file}: broken local link`);
  }
}
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
for (const file of docs) {
  for (const [, name] of readFileSync(file, 'utf8').matchAll(/npm(?:\.sh)? run ([\w:-]+)/g)) {
    if (!Object.hasOwn(pkg.scripts, name)) failures.push(`${file}: undocumented/nonexistent command ${name}`);
  }
}
for (const section of ['dependencies', 'devDependencies']) {
  for (const [name, version] of Object.entries(pkg[section])) {
    if (!/^\d+\.\d+\.\d+$/.test(version)) failures.push(`${name}: direct dependency must pin a stable version`);
  }
}
if (!existsSync('package-lock.json')) failures.push('Missing package-lock.json');
if (/\bbuild\b/.test(pkg.scripts.verify)) failures.push('verify must not invoke build');
const workflow = readFileSync('.github/workflows/verify.yml', 'utf8');
if (/run:.*\b(build|deploy)\b/.test(workflow)) failures.push('PR workflow must not build/deploy');
if (files.some(file => /(^|\/)\.env(?:\..*)?$/.test(file) && !file.endsWith('.env.example'))) failures.push('Unignored environment file');

// Compare actual local secrets without printing their values or matching source lines.
const secrets = existsSync('.env.local') ? Object.entries(parseEnv(readFileSync('.env.local', 'utf8')))
  .filter(([key, value]) => /SECRET|PASSWORD|API_KEY|DATABASE_URL|CLIENT_ID/.test(key) && value.length >= 12)
  .map(([, value]) => value) : [];
for (const file of files) {
  if (!statSync(file, {throwIfNoEntry: false})?.isFile() || ['.jpg', '.webp', '.png', '.ico', '.woff2'].includes(extname(file))) continue;
  const contents = readFileSync(file, 'utf8');
  if (secrets.some(secret => contents.includes(secret))) failures.push(`${file}: contains a local secret; value hidden`);
  const isUkrainianResource = file === 'messages/uk.json' || file.endsWith('.uk.json');
  if (!isUkrainianResource && /\p{Script=Cyrillic}/u.test(contents)) failures.push(`${file}: use English outside Ukrainian localization resources`);
}
const uk = JSON.parse(readFileSync('messages/uk.json', 'utf8'));
const en = JSON.parse(readFileSync('messages/en.json', 'utf8'));
function messageKeys(messages, parent = '') {
  return Object.entries(messages).flatMap(([key, value]) => {
    const path = parent ? `${parent}.${key}` : key;
    return typeof value === 'string' ? [path] : messageKeys(value, path);
  }).sort();
}
if (JSON.stringify(messageKeys(uk)) !== JSON.stringify(messageKeys(en))) failures.push('The locale catalogs have different message keys');
if (failures.length) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`PASSED: ${docs.length} documents, links, runnable commands, stable pins, CI scope, translations and secret exclusion.`);
}
