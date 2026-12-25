import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect, it} from 'vitest';
import {checkWindowsEnvFile, createWindowsEnvFile} from '../../scripts/lib/windows-env-file.mjs';

it.skipIf(process.platform !== 'win32')('creates a private NTFS environment file and refuses broad access or replacement', () => {
  const directory = mkdtempSync(join(tmpdir(), 'foghorn-env-'));
  const file = join(directory, '.env.local');
  try {
    createWindowsEnvFile(directory, 'synthetic marker');
    checkWindowsEnvFile(directory);
    expect(() => createWindowsEnvFile(directory, 'replacement')).toThrow(expect.objectContaining({code: 'EEXIST'}));
    expect(readFileSync(file, 'utf8')).toBe('synthetic marker');
    execFileSync('icacls.exe', [file, '/grant', '*S-1-1-0:(R)'], {stdio: 'pipe', windowsHide: true});
    expect(() => checkWindowsEnvFile(directory)).toThrow('private NTFS access');
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
}, 45_000);
