import {beforeEach, expect, it, vi} from 'vitest';

const {request, getSession} = vi.hoisted(() => ({request: vi.fn(), getSession: vi.fn()}));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({headers: request}));
vi.mock('@/env/runtime', () => ({deployment: null}));
vi.mock('@/env/server', () => ({getServerEnv: () => ({EMAIL_PROVIDER: 'test'})}));
vi.mock('@/server/auth/index', () => ({getAuth: () => ({api: {getSession}})}));
const {readStoreAuth} = await import('@/server/auth/store-session');

beforeEach(() => { vi.clearAllMocks(); });

it('skips session startup only on a visit without cookies or authorization', async () => {
  request.mockResolvedValue(new Headers());
  expect(await readStoreAuth()).toMatchObject({session: {status: 'guest'}, features: {localEmail: true}});
  expect(getSession).not.toHaveBeenCalled();

  for (const name of ['cookie', 'authorization']) {
    const headers = new Headers({[name]: 'synthetic'});
    request.mockResolvedValue(headers);
    getSession.mockResolvedValueOnce(null);
    expect((await readStoreAuth()).session.status).toBe('guest');
    expect(getSession).toHaveBeenLastCalledWith({headers});
  }
  expect(getSession).toHaveBeenCalledTimes(2);
});

it('rechecks a returning shopper and keeps failed lookups distinct from signed-out visits', async () => {
  request.mockResolvedValue(new Headers({cookie: 'synthetic'}));
  getSession.mockResolvedValueOnce({user: {id: 'buyer', name: 'Test'}, session: {expiresAt: '2030-01-01T00:00:00Z'}})
    .mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(null);
  expect((await readStoreAuth()).session.status).toBe('authenticated');
  expect((await readStoreAuth()).session.status).toBe('unavailable');
  expect((await readStoreAuth()).session.status).toBe('guest');
});
