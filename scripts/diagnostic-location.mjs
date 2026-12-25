import {createHash} from 'node:crypto';
import {readFileSync, readdirSync} from 'node:fs';
import {SourceMap} from 'node:module';
import {join} from 'node:path';

function locate([release, filename, line, column]) {
  if (process.env.NETLIFY || process.env.CI || process.env.STORE_ENV) return;
  const built = JSON.parse(readFileSync('.next/required-server-files.json', 'utf8')).config.env.STORE_BUILD_COMMIT;
  if (release !== (built || 'local') || !/^(?:local|[a-f0-9]{40})$/.test(release) ||
      !/^module-[a-f0-9]{24}\.js$/.test(filename) || !/^[1-9]\d{0,6}$/.test(line) || !/^[1-9]\d{0,6}$/.test(column)) return;
  const root = '.next/server/chunks';
  for (const file of readdirSync(root, {recursive: true})) {
    if (!file.endsWith('.js')) continue;
    const path = join(root, file);
    const bytes = readFileSync(path);
    const id = createHash('sha256').update(bytes).digest('hex').slice(0, 24);
    if ('module-' + id + '.js' !== filename) continue;
    const row = Number(line) - 1;
    const offset = Number(column) - 1;
    const generated = bytes.toString('utf8').split('\n', row + 1)[row];
    if (!generated || offset >= generated.length) return;
    const map = JSON.parse(readFileSync(path + '.map', 'utf8'));
    const entry = new SourceMap(map).findEntry(row, offset);
    if (entry.generatedLine !== row || !entry.originalSource) return;
    const source = entry.originalSource.replace(/^(?:\.\.\/)+/, '');
    if (!/^src\/(?!generated\/)[\w./()[\]-]+\.tsx?$/.test(source) || source.includes('..')) return;
    const index = map.sources.indexOf(entry.originalSource);
    if (map.sourcesContent?.[index] !== readFileSync(source, 'utf8')) return;
    return source + ':' + (entry.originalLine + 1) + ':' + (entry.originalColumn + 1);
  }
}

let result;
try {
  result = locate(process.argv.slice(2));
} catch {
  // Never print raw map contents, errors, absolute paths or untrusted command arguments.
}
if (result) console.log(result);
else {
  console.error('No verified local match. Check the release, module, line, column and matching source tree.');
  process.exitCode = 1;
}
