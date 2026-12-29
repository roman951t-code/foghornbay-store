import {afterEach, expect, it, vi} from 'vitest';

vi.mock('server-only', () => ({}));
const query = vi.fn();
let db = {$queryRaw: query};
vi.mock('@/server/db', () => ({getDatabase: () => db}));
const {GET} = await import('@/app/local-catalog/[name]/route');
const {readProductSeo} = await import('@/server/catalog/publication');
const name = 'a'.repeat(64) + '.jpg';
const photo = (path = name) => GET(new Request('https://shop.invalid/local-catalog/' + path),
  {params: Promise.resolve({name: path})});

afterEach(() => {query.mockReset(); db = {$queryRaw: query};});

it('does not query malformed paths and detects the publication upgrade without restarting', async () => {
  expect((await photo(name + '.jpg')).status).toBe(404);
  expect(query).not.toHaveBeenCalled();
  query.mockResolvedValue([{ready: false}]);
  const missing = await photo();
  expect(missing.status).toBe(404);
  expect(missing.headers.get('cache-control')).toContain('no-store');
  expect(await readProductSeo(db, 'id', 'en')).toBeUndefined();
  query.mockReset().mockResolvedValueOnce([{ready: true}]).mockResolvedValueOnce([{}])
    .mockResolvedValueOnce([{jpeg: Uint8Array.of(255, 216, 255, 217)}]);
  const response = await photo();
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('image/jpeg');
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(query.mock.calls[1][0][0]).toContain('store_apply_due()');
  expect(query.mock.calls[2][1]).toBe('/local-catalog/' + name);
  query.mockResolvedValueOnce([{}]).mockResolvedValueOnce([{jpeg: null}]);
  expect((await photo()).status).toBe(404);
  query.mockRejectedValueOnce(new Error('unavailable'));
  expect((await photo()).status).toBe(503);
});

it('binds product and language and returns only the selected published metadata', async () => {
  const seo = {title: 'Catalog', description: 'Details'};
  query.mockResolvedValueOnce([{ready: true}]).mockResolvedValueOnce([seo]).mockResolvedValueOnce([]);
  expect(await readProductSeo(db, 'id', 'uk')).toEqual(seo);
  expect(query.mock.calls[1].slice(1)).toEqual(['id', 'uk']);
  expect(await readProductSeo(db, 'id', 'en')).toBeUndefined();
});
