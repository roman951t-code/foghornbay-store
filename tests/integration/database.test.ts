import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';

vi.mock('server-only', () => ({}));
const {createDatabaseClient} = await import('@/server/db/factory');
const database = createDatabaseClient(assertLocalDatabase(process.env.DATABASE_URL, 'test'));
const prefix = `integration-${randomUUID()}-`;

beforeAll(async () => {await database.$connect();});
afterAll(async () => {
  await database.storeSetting.deleteMany({where: {key: {startsWith: prefix}}});
  await database.$disconnect();
});

describe('real isolated PostgreSQL with Prisma', () => {
  it('connects to the intended test database on PostgreSQL 18', async () => {
    const rows = await database.$queryRaw<{name: string; version: number}[]>`SELECT current_database() AS name, current_setting('server_version_num')::int AS version`;
    expect(rows[0].name).toBe('store_fullstack_test');
    expect(rows[0].version).toBeGreaterThanOrEqual(180000);
  });
  it('persists JSON and enforces the unique setting key', async () => {
    const key = prefix + 'roundtrip';
    await database.storeSetting.create({data: {key, value: {locale: 'uk'}}});
    expect((await database.storeSetting.findUniqueOrThrow({where: {key}})).value).toEqual({locale: 'uk'});
    await expect(database.storeSetting.create({data: {key, value: {locale: 'en'}}})).rejects.toMatchObject({code: 'P2002'});
  });
  it('rolls back writes when a transaction fails', async () => {
    const key = prefix + 'rollback';
    await expect(database.$transaction(async tx => {
      await tx.storeSetting.create({data: {key, value: {rollback: true}}});
      throw new Error('intentional-test-rollback');
    })).rejects.toThrow('intentional-test-rollback');
    expect(await database.storeSetting.findUnique({where: {key}})).toBeNull();
  });
});
