import {randomUUID} from 'node:crypto';
import {readdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {Pool} from 'pg';
import {PrismaPg} from '@prisma/adapter-pg';
import {PrismaClient} from '@/generated/prisma/client';
import {prismaPoolConfig} from '@/server/db/pool-config';

// Tests own only their generated schema. The surrounding database can contain permanent receipts.
export function temporaryDatabase(guardedUrl: string) {
  const schema = 'fixture_' + randomUUID().replaceAll('-', '');
  const pool = new Pool(prismaPoolConfig(guardedUrl, {options: '-c search_path=' + schema, max: 6}));
  const db = new PrismaClient({adapter: new PrismaPg(pool, {schema})});
  let created = false;
  return {
    db,
    // A second independent pool exercises the same isolated schema from another worker.
    worker() {
      return new PrismaClient({adapter: new PrismaPg(prismaPoolConfig(guardedUrl, {
        options: '-c search_path=' + schema, max: 3
      }), {schema})});
    },
    async migrate() {
      const connection = await pool.connect();
      try {
        await connection.query('CREATE SCHEMA ' + schema);
        created = true;
        const directory = 'prisma/migrations';
        const migrations = (await readdir(directory, {withFileTypes: true})).filter(entry => entry.isDirectory());
        for (const {name} of migrations.sort((a, b) => a.name.localeCompare(b.name))) {
          await connection.query(await readFile(join(directory, name, 'migration.sql'), 'utf8'));
        }
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally {
        connection.release();
      }
    },
    async close() {
      try {
        await db.$disconnect();
        if (created) await pool.query('DROP SCHEMA ' + schema + ' CASCADE');
      } finally {
        await pool.end();
      }
    }
  };
}
