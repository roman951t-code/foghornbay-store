import {afterAll, beforeAll, expect, it, vi} from 'vitest';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import {temporaryDatabase} from './temporary-database';

vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({getDatabase: () => db}));
const storage = temporaryDatabase(assertLocalDatabase(process.env.DATABASE_URL, 'test'));
const {db} = storage;
const {getCatalogDatabase, readProductSeo} = await import('@/server/catalog/publication');
const {localImageBytes} = await import('@/server/catalog/local-image');

beforeAll(storage.migrate, 60000);
afterAll(storage.close);

it('uses optional publication functions only after installation in the disposable schema', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const photo = '/local-catalog/' + 'a'.repeat(64) + '.jpg';
  expect(await getCatalogDatabase()).toBe(db);
  expect(await readProductSeo(db, id, 'en')).toBeUndefined();
  expect(await localImageBytes(db, photo)).toBeNull();

  // A tiny publisher stands in for a separate catalog editor. No global tables or grants.
  await db.$executeRaw`CREATE TABLE demo_release (
    product uuid PRIMARY KEY, path text, due timestamptz, visible boolean DEFAULT false
  )`;
  await db.$executeRaw`INSERT INTO demo_release (product, path, due)
    VALUES (${id}::uuid, ${photo}, now() + interval '1 hour')`;
  await db.$executeRaw`CREATE FUNCTION store_apply_due() RETURNS boolean LANGUAGE sql AS $$
    UPDATE demo_release SET visible = true WHERE due <= now() AND NOT visible;
    SELECT true
  $$`;
  await db.$executeRaw`CREATE FUNCTION store_product_seo(target uuid, lang text)
    RETURNS TABLE(title text, description text) LANGUAGE sql AS $$
    SELECT 'Desk lamp'::text, 'Warm light'::text FROM demo_release
    WHERE visible AND product = target AND lang = 'en'
  $$`;
  await db.$executeRaw`CREATE FUNCTION store_product_photo(url text) RETURNS bytea LANGUAGE sql AS $$
    SELECT decode('ffd8ffd9', 'hex') FROM demo_release WHERE visible AND path = url
  $$`;

  await getCatalogDatabase();
  expect(await localImageBytes(db, photo)).toBeNull();
  await db.$executeRaw`UPDATE demo_release SET due = now()`;
  await getCatalogDatabase();
  expect(await readProductSeo(db, id, 'en')).toEqual({title: 'Desk lamp', description: 'Warm light'});
  expect(await readProductSeo(db, id, 'uk')).toBeUndefined();
  expect(Array.from((await localImageBytes(db, photo))!)).toEqual([255, 216, 255, 217]);
  await db.$executeRaw`DELETE FROM demo_release`;
  expect(await localImageBytes(db, photo)).toBeNull();
  expect(await readProductSeo(db, id, 'en')).toBeUndefined();
});
