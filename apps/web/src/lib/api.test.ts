import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { API_CONTRACT_REVISION, handoffResponseSchema, meResponseSchema } from '@hive/contracts';
import { api, ApiError, CONTRACT_ERROR_MESSAGE, ContractError, onUnauthorized, setApiOrg } from './api';
import { serverContract } from './server-contract';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setApiOrg(null);
  serverContract.reset();
});

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const me = { user: { id: 'u1', email: 'a@x', name: 'Ala', avatarUrl: null, createdAt: '2026-11-29T10:00:00Z' }, orgs: [], settings: {} };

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
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Wymagane logowanie' } }), { status: 401 })),
    );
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
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('failed'))),
    );
    await expect(api.get('/api/me')).rejects.toMatchObject({ code: 'network', status: 0, message: 'Brak połączenia z serwerem Hive5' });
  });

  it('does not report "no connection" when the server answers but the request was blocked', async () => {
    // a failed CORS preflight rejects fetch just like an outage, but the health check still gets through
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) =>
      init?.method === 'PUT' ? Promise.reject(new TypeError('Failed to fetch')) : new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const err = (await api.put('/api/team/settings', { maxConcurrentRuns: 3 }).catch((e: unknown) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe('blocked');
    expect(err.message).not.toContain('Brak połączenia');
    expect(err.message).toContain('PUT /api/team/settings');
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/health');
  });

  it('surfaces the server error message for PUT requests', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: { code: 'forbidden', message: 'Tylko administrator' } }), { status: 403 })),
    );
    await expect(api.put('/api/team/settings', {})).rejects.toMatchObject({ status: 403, code: 'forbidden', message: 'Tylko administrator' });
  });
});

describe('api client: response validation (PLQ-422)', () => {
  it('returns the parsed body when it matches the schema (unknown fields pass)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ ...me, beta: true })),
    );
    const parsed = await api.get('/api/me', meResponseSchema);
    expect(parsed.user.name).toBe('Ala');
    expect(parsed).toMatchObject({ beta: true });
  });

  it('throws a ContractError with the endpoint, the issues and both revisions on a mismatch', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ ...me, user: { ...me.user, name: 42 } })),
    );
    serverContract.announce({ contractRevision: 1, capabilities: [] });
    serverContract.noteVersion('1.7.0');
    const err = (await api.get('/api/me', meResponseSchema, { query: { x: 1 } }).catch((e: unknown) => e)) as ContractError;
    expect(err).toBeInstanceOf(ContractError);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe('contract_mismatch');
    expect(err.status).toBe(200);
    expect(err.endpoint).toBe('GET /api/me');
    expect(err.issues).toEqual([expect.objectContaining({ path: 'user.name' })]);
    expect(err.serverRevision).toBe(1);
    expect(err.clientRevision).toBe(API_CONTRACT_REVISION);
    expect(err.serverVersion).toBe('1.7.0');
    expect(err.message).toContain(CONTRACT_ERROR_MESSAGE);
    expect(err.message).toContain('GET /api/me');
    expect(err.message).toContain('kontrakt serwera: 1 (Hive5 1.7.0)');
  });

  it('says the server revision is unknown before the server announced it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse('<html>proxy</html>')),
    );
    const err = (await api.get('/api/me', meResponseSchema).catch((e: unknown) => e)) as ContractError;
    expect(err.serverRevision).toBeNull();
    expect(err.message).toContain('kontrakt serwera: nieznany');
  });

  it('validates bodies of mutations too, and keeps the request options', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchMock = vi.fn(async () => jsonResponse({ handoff: { id: 'h1' } }));
    vi.stubGlobal('fetch', fetchMock);
    setApiOrg('org-1');
    const err = await api.post('/api/team/handoffs/h1/cancel', {}, handoffResponseSchema, { headers: { 'x-test': '1' } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ContractError);
    expect((err as ContractError).endpoint).toBe('POST /api/team/handoffs/h1/cancel');
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)['x-test']).toBe('1');
    expect((init.headers as Record<string, string>)['x-hive-org']).toBe('org-1');
  });

  it('a 204 against a schema that needs a body is a mismatch, not undefined', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    await expect(api.delete('/api/x', z.object({ ok: z.boolean() }))).rejects.toBeInstanceOf(ContractError);
  });

  it('error statuses stay ApiErrors (the schema describes the success body only)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { code: 'forbidden', message: 'Nie' } }, 403)),
    );
    const err = await api.get('/api/me', meResponseSchema).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).not.toBeInstanceOf(ContractError);
  });

  it('the unchecked escape hatch still returns the raw body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ anything: 1 })),
    );
    await expect(api.get<{ anything: number }>('/api/legacy')).resolves.toEqual({ anything: 1 });
  });
});
