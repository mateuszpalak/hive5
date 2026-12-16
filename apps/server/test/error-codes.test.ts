import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ZodError, z } from 'zod';
import { apiErrorBodyStrictSchema, type ApiErrorCode, type MeResponse } from '@hive/contracts';
import { DeviceRequestError, HttpError, RequestValidationError, ServiceUnavailableError, parseRequest, toApiError } from '../src/core/errors.ts';
import { routeParams } from '../src/core/route-params.ts';
import { createTestApp, type TestApp } from './helpers.ts';

const expectError = (res: { statusCode: number; json: () => unknown }, status: number, code: ApiErrorCode) => {
  expect(res.statusCode).toBe(status);
  const body = apiErrorBodyStrictSchema.parse(res.json());
  expect(body.error.code).toBe(code);
  return body;
};

describe('API error codes (PLQ-425)', () => {
  let t: TestApp;
  let owner: string;
  let member: string;
  beforeAll(async () => {
    t = await createTestApp();
    owner = (await t.login('wlasciciel@example.com')).token;
    member = (await t.login('czlonek@example.com')).token;
  });
  afterAll(() => t.close());

  it('answers 401 unauthorized without a session', async () => {
    expectError(await t.app.inject({ url: '/api/me' }), 401, 'unauthorized');
  });

  it('answers 404 not_found for unknown routes and missing entities', async () => {
    expectError(await t.app.inject({ url: '/api/no-such-route' }), 404, 'not_found');
    expectError(await t.app.inject({ url: '/api/projects/00000000-0000-4000-8000-000000000000', headers: t.bearer(owner) }), 404, 'not_found');
  });

  it('answers 403 forbidden for a role that is too low', async () => {
    expectError(await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(member), payload: { name: 'Not allowed', settings: { githubRepo: 'acme/nope' } } }), 403, 'forbidden');
  });

  it('answers 409 conflict for a duplicate', async () => {
    expect((await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner), payload: { name: 'Sklep' } })).statusCode).toBe(201);
    expectError(await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner), payload: { name: 'Sklep' } }), 409, 'conflict');
  });

  it('maps zod failures to 400 validation_failed with the issues as details', async () => {
    const body = expectError(await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner), payload: { name: 42 } }), 400, 'validation_failed');
    expect(Array.isArray(body.error.details)).toBe(true);
  });

  it('answers 400 validation_failed for malformed route params (PLQ-651)', async () => {
    const me = (await t.app.inject({ url: '/api/me', headers: t.bearer(owner) })).json() as MeResponse;
    const requests: { method: 'GET' | 'DELETE'; url: string }[] = [
      { method: 'GET', url: '/api/projects/not-a-uuid' },
      { method: 'GET', url: '/api/projects/not-a-uuid/repos' },
      { method: 'DELETE', url: '/api/me/tokens/not-a-uuid' },
      { method: 'GET', url: `/api/orgs/${me.orgs[0]!.id}/members/not-a-uuid` },
    ];
    for (const { method, url } of requests) {
      const body = expectError(await t.app.inject({ method, url, headers: t.bearer(owner) }), 400, 'validation_failed');
      expect(Array.isArray(body.error.details), url).toBe(true);
    }
  });

  it('maps Fastify body-parse failures to 400 validation_failed with a Polish message', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/api/projects', headers: { ...t.bearer(owner), 'content-type': 'application/json' }, payload: '{"name":' });
    const body = expectError(res, 400, 'validation_failed');
    expect(body.error.message).toBe('Invalid request data');
  });
});

describe('toApiError', () => {
  const dev = { exposeInternal: true };
  const prod = { exposeInternal: false };
  const framework = (statusCode: number) => Object.assign(new Error('framework message'), { statusCode, code: 'FST_SOMETHING' });

  it('keeps HttpError status, code, message and details', () => {
    expect(toApiError(new HttpError(409, 'canvas_conflict', 'Zmieniony', { current: 1 }), prod)).toEqual({
      status: 409,
      body: { error: { code: 'canvas_conflict', message: 'Zmieniony', details: { current: 1 } } },
      unexpected: false,
    });
  });

  it('maps request validation, devices, missing services and framework errors to closed codes', () => {
    let invalid: unknown;
    try {
      parseRequest(z.object({ a: z.string() }), {});
    } catch (err) {
      invalid = err;
    }
    expect(invalid).toBeInstanceOf(RequestValidationError);
    expect(toApiError(invalid, prod)).toMatchObject({ status: 400, body: { error: { code: 'validation_failed' } }, unexpected: false });
    expect(toApiError(new DeviceRequestError('The device is offline'), prod)).toMatchObject({ status: 400, body: { error: { code: 'bad_request', message: 'The device is offline' } } });
    expect(toApiError(new ServiceUnavailableError('chat'), prod)).toMatchObject({ status: 503, body: { error: { code: 'service_unavailable' } } });
    const cases: [number, ApiErrorCode][] = [
      [400, 'validation_failed'],
      [404, 'not_found'],
      [413, 'payload_too_large'],
      [415, 'unsupported_media_type'],
      [429, 'rate_limited'],
      [418, 'bad_request'],
    ];
    for (const [status, code] of cases) {
      const res = toApiError(framework(status), prod);
      expect(res.status).toBe(status);
      expect(apiErrorBodyStrictSchema.parse(res.body).error.code).toBe(code);
      expect(res.body.error.message).not.toBe('framework message');
    }
  });

  it('treats a ZodError from internal data as an unexpected 500', () => {
    const zod = z.object({ a: z.string() }).safeParse({});
    expect(zod.error).toBeInstanceOf(ZodError);
    expect(toApiError(zod.error, prod)).toMatchObject({ status: 500, body: { error: { code: 'internal' } }, unexpected: true });
  });

  it('hides internal messages in production and flags them for logging', () => {
    expect(toApiError(new Error('db password leaked'), prod)).toEqual({ status: 500, body: { error: { code: 'internal', message: 'Server error', key: 'serverError' } }, unexpected: true });
    expect(toApiError(new Error('boom'), dev).body.error.message).toBe('boom');
    expect(toApiError(framework(503), prod)).toMatchObject({ status: 500, unexpected: true });
    expect(toApiError('not an error', dev).body.error).toEqual({ code: 'internal', message: 'Server error', key: 'serverError' });
  });
});

describe('routeParams', () => {
  const params = z.object({ id: z.string().uuid() });

  it('returns the parsed params', () => {
    const id = '00000000-0000-4000-8000-000000000000';
    expect(routeParams({ params: { id } }, params)).toEqual({ id });
  });

  it('throws a RequestValidationError that maps to 400 validation_failed', () => {
    let caught: unknown;
    try {
      routeParams({ params: { id: 'nope' } }, params);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RequestValidationError);
    expect(toApiError(caught, { exposeInternal: false })).toMatchObject({ status: 400, body: { error: { code: 'validation_failed' } } });
  });
});
