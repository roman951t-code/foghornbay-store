import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';

export const source = 'prisma/migrations';
export const previous = '20261212000100_returned_fulfillment';
const release = '20261215000100_checkout_acknowledgements';

export async function migrationManifest() {
  const files = await readdir(source, {withFileTypes: true});
  const names = files.filter(file => file.isDirectory()).map(file => file.name).sort();
  assert.equal(names.length, 15, 'Review the new release migrations before rehearsing');
  assert.deepEqual(names.slice(-4), [previous, '20261213000100_checkout_profile', '20261214000100_request_windows', release]);
  return Promise.all(names.map(async name => {
    const sql = await readFile(join(source, name, 'migration.sql'));
    return {name, checksum: createHash('sha256').update(sql).digest('hex')};
  }));
}
