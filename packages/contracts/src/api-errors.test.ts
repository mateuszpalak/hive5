import { describe, expect, it } from 'vitest';
import { API_ERROR_CODES, apiErrorBody, apiErrorBodySchema, apiErrorBodyStrictSchema, isApiErrorCode } from './api-errors.ts';
import { CANVAS_CONFLICT_CODE } from './canvas.ts';

describe('ApiErrorCode', () => {
  it('is a list of unique snake_case codes', () => {
    expect(new Set(API_ERROR_CODES).size).toBe(API_ERROR_CODES.length);
    for (const code of API_ERROR_CODES) expect(code).toMatch(/^[a-z]+(_[a-z]+)*$/);
  });

  it('keeps the wire codes older clients match on', () => {
    for (const code of ['unauthorized', 'forbidden', 'not_found', 'conflict', 'internal', 'service_unavailable', 'feature_disabled', CANVAS_CONFLICT_CODE]) expect(isApiErrorCode(code)).toBe(true);
    expect(isApiErrorCode('validation_error')).toBe(false);
    expect(isApiErrorCode('http_error')).toBe(false);
  });
});

describe('error body schemas', () => {
  it('builds bodies without an empty details key', () => {
    expect(apiErrorBody('not_found', 'Nie znaleziono')).toEqual({ error: { code: 'not_found', message: 'Nie znaleziono' } });
    expect(apiErrorBody('conflict', 'Konflikt', { current: 1 })).toEqual({ error: { code: 'conflict', message: 'Konflikt', details: { current: 1 } } });
  });

  it('the strict schema accepts only known codes', () => {
    expect(apiErrorBodyStrictSchema.safeParse(apiErrorBody('rate_limited', 'Za dużo żądań')).success).toBe(true);
    expect(apiErrorBodyStrictSchema.safeParse({ error: { code: 'something_new', message: 'x' } }).success).toBe(false);
    expect(apiErrorBodyStrictSchema.safeParse({ error: { code: 'not_found', message: 'x', extra: 1 } }).success).toBe(false);
  });

  it('the client schema accepts codes from a newer server', () => {
    expect(apiErrorBodySchema.safeParse({ error: { code: 'something_new', message: 'Nowy błąd', details: [1] } }).success).toBe(true);
    expect(apiErrorBodySchema.safeParse({ error: 'string' }).success).toBe(false);
    expect(apiErrorBodySchema.safeParse({ error: { code: 1, message: 'x' } }).success).toBe(false);
  });
});
