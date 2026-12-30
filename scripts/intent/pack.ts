import {writeFile} from 'node:fs/promises';
import {contentKey, dimensions, model, productText, readCatalog} from '../../src/server/catalog/intent/cloudflare';
import {publicCatalog} from './catalog';
import {directory} from './local';

// Rebuild solely from the reviewed public fixture. Never copy the local directory or query vectors.
const catalog = await publicCatalog();
const source = await readCatalog(directory);
const keys = [...new Set([...catalog.en, ...catalog.uk].map(item => contentKey(productText(item))))].sort();
const vectors: Record<string, string> = {};
for (const key of keys) {
  const row = source[key];
  if (!row || Math.abs(1 - Math.hypot(...row)) > 0.00001) throw new Error('Missing or invalid public embedding');
  const bytes = Buffer.alloc(dimensions * 4);
  row.forEach((value, i) => bytes.writeFloatLE(value, i * 4));
  vectors[key] = bytes.toString('base64');
}
await writeFile('src/server/catalog/intent/catalog.json', JSON.stringify({model, vectors}, null, 2) + '\n');
console.log('Packed ' + keys.length + ' public document embeddings for server search.');
