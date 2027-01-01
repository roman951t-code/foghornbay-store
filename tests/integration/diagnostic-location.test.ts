import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempDisposableSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {expect, it} from 'vitest';

it('resolves only matching private diagnostics without exposing paths or source text', () => {
  const folder = mkdtempDisposableSync(join(tmpdir(), 'store-diagnostic-'));
  try {
    const cwd = folder.path;
    const release = 'b'.repeat(40);
    const source = 'const internal = "private";';
    const bytes = 'let x=1;';
    const alias = 'module-' + createHash('sha256').update(bytes).digest('hex').slice(0, 24) + '.js';
    const chunk = join(cwd, '.next/server/chunks/fixture.js');
    const file = join(cwd, 'src/location.ts');
    mkdirSync(join(cwd, '.next/server/chunks'), {recursive: true});
    mkdirSync(join(cwd, 'src'));
    writeFileSync(file, source);
    writeFileSync(join(cwd, '.next/required-server-files.json'),
      JSON.stringify({config: {env: {STORE_BUILD_COMMIT: release}}}));
    writeFileSync(chunk, bytes);
    writeFileSync(chunk + '.map', JSON.stringify({
      version: 3, sources: ['../../../src/location.ts'], sourcesContent: [source], names: [], mappings: 'AAAA'
    }));
    function lookup(revision = release, column = '1') {
      const result = spawnSync(process.execPath,
        [resolve('scripts/diagnostic-location.mjs'), revision, alias, '1', column],
        {cwd, encoding: 'utf8', env: {NODE_ENV: 'test', PATH: process.env.PATH}});
      expect(result.stdout + result.stderr).not.toContain(cwd);
      expect(result.stdout + result.stderr).not.toContain('private');
      return {status: result.status, output: result.stdout.trim()};
    }
    expect(lookup()).toEqual({status: 0, output: 'src/location.ts:1:1'});
    expect(lookup('a'.repeat(40)).status).toBe(1);
    expect(lookup(release, '99').status).toBe(1);
    writeFileSync(file, 'changed');
    expect(lookup().status).toBe(1);
    writeFileSync(file, source);
    writeFileSync(chunk, 'changed');
    expect(lookup().status).toBe(1);
  } finally {
    folder.remove();
  }
});
