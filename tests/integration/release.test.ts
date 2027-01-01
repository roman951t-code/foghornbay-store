import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, expect, it, vi} from 'vitest';
import {getDatabase} from '@/server/db';
import {hasBuildDatabase} from '@/env/server';
import {register} from '@/instrumentation';
import {checkRevision, checkToolchain, readJson, validateLock} from '../../scripts/verification/inputs.mjs';
import {checkBytes, prepareStaticHeaders, privateValues} from '../../scripts/verification/artifact.mjs';

vi.mock('server-only', () => ({}));
vi.mock('@/env/runtime', () => ({deployment: {stage: 'preview'}}));

describe('release controls', () => {
  it('keeps Preview startup evidence limited to the compiled revision and running Node version', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const commit = 'b'.repeat(40);
    try {
      vi.stubEnv('STORE_BUILD_COMMIT', commit);
      vi.stubEnv('NEXT_RUNTIME', 'edge');
      await register();
      vi.stubEnv('NEXT_RUNTIME', 'nodejs');
      vi.stubEnv('STORE_BUILD_COMMIT', 'unreviewed');
      await register();
      expect(info).not.toHaveBeenCalled();
      vi.stubEnv('STORE_BUILD_COMMIT', commit);
      await register();
      expect(info.mock.calls).toEqual([[JSON.stringify({event: 'preview-start', commit, node: process.versions.node})]]);
    } finally {
      info.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('adds CDN exclusions only to Preview and stops on a stale file before Production', () => {
    const directory = mkdtempSync(join(tmpdir(), 'store-headers-'));
    try {
      const file = join(directory, '_headers');
      prepareStaticHeaders('production', directory);
      expect(existsSync(file)).toBe(false);
      prepareStaticHeaders('preview', directory);
      expect(readFileSync(file, 'utf8')).toBe('/*\n  X-Robots-Tag: noindex, nofollow\n');
      expect(() => prepareStaticHeaders('production', directory)).toThrow('Unexpected static header file');
      expect(() => prepareStaticHeaders('preview', directory)).toThrow('Unexpected static header file');
    } finally {
      rmSync(directory, {recursive: true, force: true});
    }
  });

  it('blocks even cached database clients during hosted rendering and restores runtime access', () => {
    const cached = {};
    try {
      vi.stubGlobal('storeDatabase', cached);
      vi.stubEnv('DATABASE_URL', 'unused');
      vi.stubEnv('NEXT_PHASE', 'phase-production-build');
      expect(hasBuildDatabase()).toBe(false);
      expect(() => getDatabase()).toThrow(/disabled during hosted build/);
      vi.stubEnv('NEXT_PHASE', 'phase-production-server');
      expect(getDatabase()).toBe(cached);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('checks the pinned graph and fails on an unverified tarball, bundle or install hook', () => {
    const manifest = readJson('package.json');
    const lock = readJson('package-lock.json');
    checkToolchain(process.versions.node, manifest.engines.npm);
    expect(() => checkToolchain('0.0.0', manifest.engines.npm)).toThrow();
    expect(() => checkToolchain(process.versions.node, '0.0.0')).toThrow();
    const next = lock.packages['node_modules/next'];
    for (const patch of [{integrity: ''}, {resolved: 'https://example.com/next/-/next.tgz'},
      {inBundle: true, resolved: undefined}, {hasInstallScript: true}, {link: true}]) {
      const packages = {...lock.packages, 'node_modules/next': {...next, ...patch}};
      expect(() => validateLock(manifest, {...lock, packages})).toThrow();
    }
  });

  it('requires the full reviewed revision and a clean tree', () => {
    const head = 'b'.repeat(40);
    checkRevision(head, head, '');
    for (const ref of [undefined, head.slice(0, 7), 'c'.repeat(40)]) {
      expect(() => checkRevision(ref, head, '')).toThrow();
    }
    expect(() => checkRevision(head, head, ' M package-lock.json')).toThrow();
  });

  it('rejects private markers in logs, server maps and public payloads without reflecting values', () => {
    const value = 'private test marker/' + 'a'.repeat(32);
    const markers = privateValues({BETTER_AUTH_SECRET: value});
    for (const text of [value, encodeURIComponent(value)]) {
      expect(() => checkBytes(Buffer.from(text), markers)).toThrow(/^Private value in output$/);
    }
    for (const marker of ['//# sourceMappingURL=data:application/json', 'GOOGLE_CLIENT_SECRET', '.local/auth-inbox']) {
      expect(() => checkBytes(Buffer.from(marker), [], true)).toThrow(/^Private marker/);
    }
    checkBytes(Buffer.from('public article'), markers, true);
  });

  it('limits CI to read-only verification with no deployment job', () => {
    const workflow = readFileSync('.github/workflows/verify.yml', 'utf8');
    expect(workflow).toContain('contents: read');
    expect(workflow).toContain('run: npm run verify');
    expect(workflow).not.toMatch(/: write|candidate:|review:|deploy|release:approve/);
    expect(existsSync('netlify.toml')).toBe(false);
    expect(readJson('package.json').scripts).not.toHaveProperty('release:approve');
  });
});
