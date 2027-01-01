import {createHash} from 'node:crypto';
import {cpus, totalmem} from 'node:os';
import {PrismaPg} from '@prisma/adapter-pg';
import {Client} from 'pg';
import {PrismaClient, type Prisma} from '../src/generated/prisma/client';
import {prismaPoolConfig} from '../src/server/db/pool-config';
import {parseCatalogQuery} from '../src/lib/catalog-query';
import {getCatalogDirectory, getCatalogListing, getPublicCategory} from '../src/server/catalog/category-tree';
import {getPublicProductBySlug} from '../src/server/catalog/published-product';
import {getSearchSuggestions} from '../src/server/catalog/search';
import {getPublicHomeFeatures} from '../src/server/content/public-content';
import {assertPerformanceIdentity, performanceDatabaseUrl} from './lib/performance-database';
import {loadProjectEnv} from './lib/load-env.mjs';
import {isListingQuery} from './mixed-load/observe.mjs';

const warmups = 2;
const samples = 15;
const round = (n: number) => Number(n.toFixed(2));

type PlanNode = {
  'Node Type': string; 'CTE Name'?: string; 'Relation Name'?: string; 'Index Name'?: string;
  'Actual Loops': number; 'Actual Rows': number; 'Rows Removed by Filter'?: number; Plans?: PlanNode[];
};

function repeatedScans(node: PlanNode): object[] {
  const children = (node.Plans ?? []).flatMap(repeatedScans);
  if (node['Actual Loops'] <= 1 || !node['Node Type'].includes('Scan')) return children;
  return [{scan: node['Node Type'], source: node['CTE Name'] ?? node['Index Name'] ?? node['Relation Name'],
    loops: node['Actual Loops'], rowsPerLoop: node['Actual Rows'], filteredPerLoop: node['Rows Removed by Filter'] ?? 0}, ...children];
}

async function main() {
  loadProjectEnv();
  const connectionString = performanceDatabaseUrl(process.env.TEST_DATABASE_URL);
  const config = prismaPoolConfig(connectionString, {options: '-c default_transaction_read_only=on -c search_path=public'});
  const sql = new Client(config);
  const db = new PrismaClient({adapter: new PrismaPg(config), log: [{level: 'query', emit: 'event'}]});
  let events: Prisma.QueryEvent[] = [];
  db.$on('query', event => events.push(event));
  await sql.connect();
  try {
    const {rows: [identity]} = await sql.query('SELECT current_database() AS name, current_user AS role');
    assertPerformanceIdentity(identity);
    const {rows: [dataset]} = await sql.query(`SELECT current_setting('server_version') AS postgres,
      (SELECT count(*)::int FROM "Product") AS products, (SELECT count(*)::int FROM "ProductVariant") AS skus,
      (SELECT count(*)::int FROM "ProductTranslation") AS translations, (SELECT count(*)::int FROM "Category") AS categories,
      (SELECT count(*)::int FROM "ProductMedia") AS photos, (SELECT count(*)::int FROM "CollectionProduct") AS memberships,
      (SELECT "usdToUah" FROM "ExchangeRate" ORDER BY version DESC LIMIT 1) AS "usdToUah"`);
    if (dataset.products !== 1000) throw new Error('Run db:seed:performance before measuring the 1,000-product fixture.');
    const results = [];
    for (const [name, run] of [
      ['catalog-1', () => getCatalogListing(db, 'en', parseCatalogQuery({perPage: '1'}))],
      ['catalog-16', () => getCatalogListing(db, 'en', parseCatalogQuery({}))],
      ['catalog-50', () => getCatalogListing(db, 'en', parseCatalogQuery({perPage: '50'}))],
      ['filtered-page', () => getCatalogListing(db, 'en', parseCatalogQuery({inStock: '1', sort: 'price-asc', page: '5'}))],
      ['search', () => getSearchSuggestions(db, 'en', 'arco')],
      ['department', () => getPublicCategory(db, 'en', ['electronics'], parseCatalogQuery({}))],
      ['product', () => getPublicProductBySlug(db, 'en', 'perf-arco-studio-p01')],
      ['home-directory', () => getCatalogDirectory(db, 'en')],
      ['home-features', () => getPublicHomeFeatures(db, 'en')],
      ['catalog-uk', () => getCatalogListing(db, 'uk', parseCatalogQuery({}))]
    ] as const) {
      const durations = [];
      const counts = [];
      let result: unknown;
      for (let i = -warmups; i < samples; i++) {
        events = [];
        const start = performance.now();
        result = await run();
        const elapsed = performance.now() - start;
        if (!result) throw new Error('Missing performance fixture for ' + name);
        if (i >= 0) {
          durations.push(round(elapsed));
          counts.push(events.filter(e => /^\s*(SELECT|WITH)\b/i.test(e.query)).length);
        }
      }
      const sorted = [...durations].sort((a, b) => a - b);
      let plan;
      if (name === 'catalog-50') {
        const statement = events.find(event => isListingQuery(event.query));
        if (!statement) throw new Error('Listing statement missing from query log.');
        const explained = await sql.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + statement.query, JSON.parse(statement.params));
        const root = explained.rows[0]['QUERY PLAN'][0];
        plan = {executionMs: root['Execution Time'], hitBlocks: root.Plan['Shared Hit Blocks'],
          readBlocks: root.Plan['Shared Read Blocks'], repeatedScans: repeatedScans(root.Plan)};
      }
      results.push({name, durationsMs: durations, medianMs: sorted[Math.floor(samples / 2)],
        p95Ms: sorted[Math.ceil(0.95 * samples) - 1], minSelects: Math.min(...counts), maxSelects: Math.max(...counts),
        resultHash: createHash('sha256').update(JSON.stringify(result)).digest('hex'), plan});
    }
    console.log(JSON.stringify({node: process.version, os: process.platform, cpu: cpus()[0]?.model,
      logicalCpus: cpus().length, memoryGiB: round(totalmem() / 2 ** 30), dataset, warmups, samples, results}, null, 2));
  } finally {
    await db.$disconnect();
    await sql.end();
  }
}

await main();
