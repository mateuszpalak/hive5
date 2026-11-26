import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, onUnauthorized, setApiOrg } from './api';

afterEach(() => {
  vi.unstubAllGlobals();
  setApiOrg(null);
});

describe('api client', () => {
  it('sends JSON with org header and cookie credentials (browser)', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: 1 }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    setApiOrg('org-1');
    await expect(api.post('/api/x', { a: 1 }, { query: { q: 'z', skip: undefined } })).resolves.toEqual({ ok: 1 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/x?q=z');
    expect(init.credentials).toBe('include');
    expect((init.headers as Record<string, string>)['x-hive-org']).toBe('org-1');
    expect(init.body).toBe('{"a":1}');
  });

  it('maps error bodies to ApiError and notifies on 401', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Wymagane logowanie' } }), { status: 401 })));
    const listener = vi.fn();
    const off = onUnauthorized(listener);
    const err = await api.get('/api/me').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(401);
    expect((err as ApiError).message).toBe('Wymagane logowanie');
    expect(listener).toHaveBeenCalledOnce();
    off();
  });

  it('reports network failures in Polish', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('failed'))));
    await expect(api.get('/api/me')).rejects.toMatchObject({ code: 'network', status: 0 });
  });
});
