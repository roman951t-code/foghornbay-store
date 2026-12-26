import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {cloudflare, dayUTC, InferenceStop} from '../../src/server/catalog/intent/cloudflare';
import {compare, publicCatalog, updateCatalog} from './catalog';
import {directory, prepareDirectory, readAccess} from './local';

async function main() {
  const extended = process.argv.length === 4 && process.argv[3] === '--extended';
  if ((!extended && process.argv.length !== 3) || process.argv[2] !== '--free') {
    throw new InferenceStop('Confirm Workers Free with at least 500 Neurons remaining today before using --free.');
  }
  await prepareDirectory();
  const access = await readAccess();
  if (!access) throw new InferenceStop('Missing local access.');
  const day = dayUTC();
  let requests = 0;
  let reported = 0;
  let tokens = 0;
  const encode = cloudflare(access, directory, day, fetch, count => {
    requests++;
    if (count !== null) { reported++; tokens += count; }
  });
  const catalog = await publicCatalog();
  const {vectors, encoded, reused} = await updateCatalog(directory, [...catalog.en, ...catalog.uk], encode);
  console.log('Public catalog vectors. New ' + encoded + ', reused ' + reused + '.');
  if (requests && reported === requests) console.log('Catalog input tokens reported by Cloudflare: ' + tokens);
  const results = await compare(catalog, vectors, encode, extended);
  if (extended) console.log('Set, query language, storefront, intent, result, top three and raw cosine peak.');
  for (const line of results) console.log(line);
  console.log('Successful embedding calls: ' + requests + '. ' + (reported === requests
    ? 'Total input tokens reported by Cloudflare: ' + tokens
    : 'Input usage unavailable for ' + (requests - reported) + ' calls. Check the dashboard.'));
  if (day !== dayUTC()) throw new InferenceStop('UTC day changed. Check the allocation before continuing.');
  await writeFile(join(directory, 'reviewed-day'), day, {mode: 0o600});
  console.log('BGE-M3 evaluation complete. ' + results.filter(row => row.includes(' HIT ')).length +
    '/' + results.length + ' cases matched. Review misses before any rollout. Local use only.');
}

main().catch(error => {
  console.error(error instanceof InferenceStop ? error.message : 'Indexing stopped. Check local files and connectivity. Details hidden.');
  process.exitCode = 1;
});
