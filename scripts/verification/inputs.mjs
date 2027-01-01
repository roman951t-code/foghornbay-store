import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

export const digest = data => createHash('sha256').update(data).digest('hex');
export const readJson = file => JSON.parse(readFileSync(file, 'utf8'));

// Check the graph before running any install hooks. Bundled entries inherit their
// parent's integrity only when the verified archive explicitly lists them.
export function validateLock(manifest, lock) {
  const fail = () => { throw Error('Unreviewed lockfile or install script'); };
  if (lock.lockfileVersion !== 3 || !lock.packages?.['']) fail();
  for (const [path, pkg] of Object.entries(lock.packages)) {
    if (!path) continue;
    const name = path.split('node_modules/').at(-1);
    if (pkg.inBundle) {
      const parent = lock.packages[path.slice(0, path.lastIndexOf('/node_modules/'))];
      if (pkg.resolved || pkg.link || !parent?.bundleDependencies?.includes(name) || parent.inBundle) fail();
    } else {
      const url = URL.parse(pkg.resolved);
      if (url?.origin !== 'https://registry.npmjs.org' || url.username || url.password || url.search || url.hash ||
          !url.pathname.startsWith('/' + name + '/-/') || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(pkg.integrity) || pkg.link) fail();
    }
    if (pkg.hasInstallScript && typeof manifest.allowScripts?.[name + '@' + pkg.version] !== 'boolean') fail();
  }
}

export function checkToolchain(node, npm) {
  const manifest = readJson('package.json');
  const lock = readJson('package-lock.json');
  if (node !== readFileSync('.nvmrc', 'utf8').trim() || manifest.engines.node !== node ||
      manifest.engines.npm !== npm || manifest.packageManager !== 'npm@' + npm ||
      lock.packages[''].engines.node !== node || lock.packages[''].engines.npm !== npm) {
    throw Error('Release toolchain does not match the pins');
  }
  validateLock(manifest, lock);
}

export function checkRevision(commit, head, dirty) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? '') || commit !== head || dirty) {
    throw Error('Expected a clean checkout at the exact build revision');
  }
}
