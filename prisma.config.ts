import {defineConfig} from 'prisma/config';
import {loadProjectEnv} from './scripts/lib/load-env.mjs';

loadProjectEnv();

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {path: 'prisma/migrations', seed: 'tsx scripts/seed-demo.ts'},
  datasource: {url: process.env.DATABASE_URL}
});
