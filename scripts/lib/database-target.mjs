/**
 * Only the two explicitly provisioned local databases are allowed.
 * Reject connection-string overrides before passing a URL to Prisma/pg.
 * @param {string | undefined} raw
 * @param {'dev' | 'test'} target
 */
export function assertLocalDatabase(raw, target) {
  const fail = () => {throw new Error(`Refused database operation: expected the isolated local ${target} database. Connection values are hidden.`);};
  if (!raw || !['dev', 'test'].includes(target)) return fail();
  let url;
  try {url = new URL(raw);} catch {return fail();}
  const expected = target === 'test'
    ? {port: '56433', database: '/store_fullstack_test', user: 'store_test'}
    : {port: '56432', database: '/store_fullstack', user: 'store_app'};
  if (!['postgres:', 'postgresql:'].includes(url.protocol)
    || !['127.0.0.1', 'localhost'].includes(url.hostname)
    || url.port !== expected.port || url.pathname !== expected.database
    || url.username !== expected.user || !url.password || url.hash
    || [...url.searchParams].some(([key, value]) => key !== 'schema' || value !== 'public')
    || url.searchParams.getAll('schema').length > 1) return fail();
  return raw;
}
