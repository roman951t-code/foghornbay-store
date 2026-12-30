import {randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Client} from 'pg';
import {loadProjectEnv} from './lib/load-env.mjs';
import {assertPerformanceIdentity, performanceDatabaseUrl} from './lib/performance-database';

const mode = process.argv[2];
if (!['build', 'start'].includes(mode) || process.argv.length !== 3) {
  throw new Error('Usage: npm run perf:preview -- build|start');
}
loadProjectEnv();
const connectionString = performanceDatabaseUrl(process.env.TEST_DATABASE_URL);
const db = new Client({connectionString});
await db.connect();
try {
  const {rows: [identity]} = await db.query('SELECT current_database() AS name, current_user AS role');
  assertPerformanceIdentity(identity);
  const {rows: [row]} = await db.query('SELECT count(*)::int AS count FROM "Product"');
  if (row.count !== 1000) throw new Error('Run db:seed:performance before building or serving the performance fixture.');
} finally {
  await db.end();
}
const next = fileURLToPath(new URL('../node_modules/next/dist/bin/next', import.meta.url));
const args = mode === 'build' ? ['build'] : ['start', '--hostname', 'localhost', '--port', '3145'];
const result = spawnSync(process.execPath, [next, ...args], {stdio: 'inherit', env: {
  ...process.env, NODE_ENV: 'production', DATABASE_URL: connectionString, BETTER_AUTH_URL: 'http://localhost:3145',
  NEXT_PUBLIC_APP_URL: 'http://localhost:3000', BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
  EMAIL_PROVIDER: 'test', RESEND_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', NEXT_TELEMETRY_DISABLED: '1'
}});
process.exitCode = result.status ?? 1;
