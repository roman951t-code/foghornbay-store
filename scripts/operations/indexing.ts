import {readFileSync} from 'node:fs';
import {z} from 'zod';
import {productionOrigin} from '../../src/env/origins';
import {routing, storeLocale, storePath} from '../../src/i18n/routing';
import {presentationRoots} from '../../src/lib/indexing';
import {informationPages} from '../../src/lib/information-pages';

// Offline worksheet only. Google results and live sitemap locations are entered independently.
const localized = (path: string) => routing.locales.map(locale => storePath(locale, path));
const roots = presentationRoots.flatMap(localized);
const articles = Object.keys(informationPages).flatMap(slug => localized('/' + slug));
const controls = ['/catalog', '/uk/catalog', '/p/deskbeam', '/uk/p/deskbeam', '/c/electronics',
  '/faq?from=demo', '/uk/catalog?inStock=1', '/en/faq'];
const paths = [...roots, ...articles, ...controls];
const utc = z.iso.datetime();
const inspection = z.strictObject({
  path: z.enum(paths),
  finding: z.enum(['UNCHECKED', 'INDEXED', 'NOINDEX', 'REDIRECT', 'DUPLICATE', 'NOT_FOUND',
    'UNKNOWN', 'DISCOVERED', 'CRAWLED_NOT_INDEXED', 'BLOCKED', 'ERROR']),
  crawledAt: utc.nullable(),
  canonical: z.enum(['UNKNOWN', 'SELF', 'OTHER_LOCALE', 'OTHER'])
});
const observation = z.strictObject({
  property: z.enum(['example.test', 'shop.example.test', productionOrigin + '/']),
  release: z.string().regex(/^[a-f0-9]{40}$/),
  launchedAt: utc,
  observedAt: utc,
  withdrawn: z.array(z.enum(articles)),
  sitemap: z.array(z.string().min(1).max(2048)),
  inspections: z.array(inspection).max(paths.length)
});

export function worksheet() {
  return {
    property: '', release: '', launchedAt: '', observedAt: '', withdrawn: [], sitemap: [],
    inspections: paths.map(path => ({path, finding: 'UNCHECKED', crawledAt: null, canonical: 'UNKNOWN'}))
  };
}

function snapshot(input: unknown) {
  const sample = observation.parse(input);
  const launch = Date.parse(sample.launchedAt);
  const observed = Date.parse(sample.observedAt);
  const byPath = new Map(sample.inspections.map(item => [item.path, item]));
  if (launch > observed || observed > Date.now() || byPath.size !== sample.inspections.length ||
      new Set(sample.withdrawn).size !== sample.withdrawn.length) throw new Error('Invalid snapshot');
  for (const item of sample.inspections) {
    if (item.crawledAt && Date.parse(item.crawledAt) > observed) throw new Error('Invalid crawl time');
    if (['UNCHECKED', 'DISCOVERED', 'UNKNOWN'].includes(item.finding) &&
        (item.crawledAt || item.canonical !== 'UNKNOWN')) throw new Error('Unexpected crawl evidence');
  }
  return {...sample, byPath, launch, observed};
}

export function coverage(input: unknown, previous?: unknown) {
  const sample = snapshot(input);
  const prior = previous === undefined ? null : snapshot(previous);
  if (prior && (prior.release !== sample.release || prior.launch !== sample.launch ||
      prior.property !== sample.property || prior.observed >= sample.observed)) throw new Error('Unrelated snapshots');
  const expected = new Set([...roots, ...articles.filter(path => !sample.withdrawn.includes(path))]);
  const locations = new Set(sample.sitemap);
  const allowed = new Set([...expected].map(path => productionOrigin + path));
  const sitemap = {
    expected: allowed.size,
    missing: [...expected].filter(path => !locations.has(productionOrigin + path)),
    // Untrusted locations can contain search terms or private parameters. Never echo them.
    unexpected: [...locations].filter(url => !allowed.has(url)).length,
    duplicates: sample.sitemap.length - locations.size
  };
  const rows = paths.map(path => {
    const item = sample.byPath.get(path);
    const eligible = expected.has(path);
    const finding = item?.finding ?? 'UNCHECKED';
    const crawled = item?.crawledAt ? Date.parse(item.crawledAt) : null;
    const current = crawled !== null && crawled >= sample.launch;
    const excluded = ['NOINDEX', 'REDIRECT', 'DUPLICATE', 'NOT_FOUND'].includes(finding);
    const status = finding === 'UNCHECKED' ? 'NOT_CHECKED' : !current ? 'PENDING' :
      finding === 'INDEXED' ? 'INDEXED' : excluded ? 'EXCLUDED' : 'PENDING';
    const issues: string[] = [];
    // Even a pre-cutover indexed catalog URL needs investigation on the reused domain.
    if (!eligible && finding === 'INDEXED') issues.push('UNEXPECTED_INDEX');
    if (eligible && excluded) issues.push('UNEXPECTED_EXCLUSION');
    if (eligible && item?.canonical === 'OTHER_LOCALE') issues.push('LANGUAGE_DUPLICATE');
    if (eligible && item?.canonical === 'OTHER') issues.push('WRONG_CANONICAL');
    if (eligible && finding === 'INDEXED' && item?.canonical === 'UNKNOWN') issues.push('CHECK_CANONICAL');
    if (finding === 'BLOCKED' || finding === 'ERROR') issues.push('CHECK_ACCESS');
    const previousFinding = prior?.byPath.get(path)?.finding ?? 'UNCHECKED';
    const refreshed = prior !== null && previousFinding !== 'UNCHECKED' && crawled !== null && crawled > prior.observed;
    const locale = storeLocale(path.split('/')[1]);
    return {path, locale, eligible, status, finding, crawledAt: item?.crawledAt ?? null, canonical: item?.canonical ?? 'UNKNOWN',
      current, previousFinding, refreshed, issues};
  });
  const summary = ['uk', 'en'].flatMap(locale => [true, false].map(eligible => {
    const group = rows.filter(row => row.locale === locale && row.eligible === eligible);
    return {locale, eligible, total: group.length, indexed: group.filter(row => row.status === 'INDEXED').length,
      excluded: group.filter(row => row.status === 'EXCLUDED').length, pending: group.filter(row => row.status === 'PENDING').length,
      unchecked: group.filter(row => row.status === 'NOT_CHECKED').length, refreshed: group.filter(row => row.refreshed).length,
      flagged: group.filter(row => row.issues.length).length};
  }));
  return {property: sample.property, release: sample.release, launchedAt: sample.launchedAt, observedAt: sample.observedAt,
    previousAt: prior?.observedAt ?? null, sitemap, summary, rows};
}

if (import.meta.main) {
  const [action, current, prior] = process.argv.slice(2);
  const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
  try {
    if (action === 'template' && process.argv.length === 3) {
      console.log(JSON.stringify(worksheet(), null, 2));
    } else if (action === 'check' && current && process.argv.length <= 5) {
      const result = coverage(read(current), prior ? read(prior) : undefined);
      console.log(JSON.stringify(result, null, 2));
    } else throw new Error('Invalid arguments');
  } catch {
    console.error('Cannot compare coverage. Check the command, worksheet fields, release and UTC timestamps.');
    process.exitCode = 1;
  }
}
