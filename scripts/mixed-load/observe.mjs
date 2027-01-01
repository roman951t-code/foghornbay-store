import {AsyncLocalStorage} from 'node:async_hooks';
import {Client, Pool} from 'pg';

// The New arrivals CTE can precede the attribute and product scopes.
export function isListingQuery(text) {
  return text.trimStart().startsWith('WITH ') && text.includes('localized_attributes AS (') &&
    text.includes('scoped_products AS (');
}

// Installed only in the disposable measurement process, after seeding. Keep SQL and values
// out of reports. Only two known public read statements are retained for local EXPLAIN.
export function observe() {
  const context = new AsyncLocalStorage();
  const statements = new Map();
  const query = Client.prototype.query;
  const connect = Pool.prototype.connect;
  const pools = new Set();
  const startBytes = new WeakMap();

  Pool.prototype.connect = function (callback) {
    const sample = context.getStore();
    if (!sample) return connect.call(this, callback);
    if (!pools.has(this)) {
      pools.add(this);
      this.on('release', (_, client) => {
        const start = startBytes.get(client);
        if (start) start.sample.bytes += client.connection.stream.bytesRead - start.bytes;
        startBytes.delete(client);
      });
    }
    const started = performance.now();
    const acquired = client => {
      sample.waits.push(performance.now() - started);
      sample.peak = Math.max(sample.peak, this.totalCount);
      startBytes.set(client, {sample, bytes: client.connection.stream.bytesRead});
      return client;
    };
    if (!callback) return connect.call(this).then(acquired);
    return connect.call(this, (err, client, done) => context.run(sample, () => {
      if (!err) acquired(client);
      callback(err, client, done);
    }));
  };

  Client.prototype.query = function (...args) {
    const sample = context.getStore();
    if (!sample) return query.apply(this, args);
    const text = (args[0].text ?? args[0]).trim();
    if (/^BEGIN\b/i.test(text)) sample.transactions++;
    if (/^(SELECT|WITH|UPDATE|DELETE|INSERT)\b/i.test(text)) sample.statements++;
    if (/^(SELECT|WITH)\b/i.test(text)) sample.reads++;
    if (isListingQuery(text) && ['category', 'filter'].includes(sample.route) ||
        text.startsWith('WITH RECURSIVE localized AS') && sample.route === 'search') {
      const key = sample.planKey ?? sample.route;
      if (!statements.has(key)) statements.set(key, {text, values: args[0].values});
    }
    const result = query.apply(this, args);
    result?.catch?.(error => sample.errors.push(/^[0-9A-Z]{5}$/.test(error.code) ? error.code : 'other'));
    return result;
  };

  return {context, statements, async close() {
    Client.prototype.query = query;
    Pool.prototype.connect = connect;
    await Promise.all([...pools].map(pool => pool.end()));
  }};
}
