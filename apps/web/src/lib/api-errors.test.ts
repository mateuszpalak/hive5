import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_ERROR_CODES } from '@hive/contracts';
import { api, ApiError } from './api';
import { GENERIC_ERROR_MESSAGE, errorCodeMessage, parseApiError } from './api-errors';

afterEach(() => vi.unstubAllGlobals());

describe('parseApiError', () => {
  it('keeps a known code with the server message and details', () => {
    expect(parseApiError(409, { error: { code: 'canvas_conflict', message: 'Zmieniony', details: { current: 2 } } })).toEqual({
      code: 'canvas_conflict',
      rawCode: 'canvas_conflict',
      message: 'Zmieniony',
      details: { current: 2 },
    });
  });

  it('turns a code from a newer server into unknown, keeping its raw value and message', () => {
    expect(parseApiError(409, { error: { code: 'brand_new_code', message: 'Nowy powód' } })).toMatchObject({ code: 'unknown', rawCode: 'brand_new_code', message: 'Nowy powód' });
    expect(parseApiError(409, { error: { code: 'brand_new_code', message: ' ' } }).message).toBe(GENERIC_ERROR_MESSAGE);
  });

  it('falls back to the status for missing or malformed bodies', () => {
    expect(parseApiError(502, '<html>Bad gateway</html>')).toMatchObject({ code: 'service_unavailable', rawCode: null, message: errorCodeMessage('service_unavailable') });
    expect(parseApiError(404, undefined).code).toBe('not_found');
    expect(parseApiError(418, { error: 'nope' })).toMatchObject({ code: 'unknown', message: GENERIC_ERROR_MESSAGE });
  });
});

describe('errorCodeMessage', () => {
  it('has a Polish message for every server code and the client codes', () => {
    for (const code of [...API_ERROR_CODES, 'network', 'blocked', 'unknown'] as const) {
      const message = errorCodeMessage(code);
      expect(message.length, code).toBeGreaterThan(3);
      expect(message, code).not.toMatch(/undefined/);
    }
  });
});

describe('ApiError from responses', () => {
  it('maps a validation_failed body through api.*', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: { code: 'validation_failed', message: 'Niepoprawne dane', details: [{ path: ['name'] }] } }), { status: 400 })),
    );
    const err = await api.post('/api/projects', { name: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 400, code: 'validation_failed', rawCode: 'validation_failed', details: [{ path: ['name'] }] });
  });

  it('gives an empty 503 a code and a Polish message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 503 })),
    );
    await expect(api.get('/api/x')).rejects.toMatchObject({ code: 'service_unavailable', message: errorCodeMessage('service_unavailable') });
  });
});
