import { ZodError } from 'zod';
import { apiErrorBody, type ApiErrorBody, type ApiErrorCode } from '@hive/contracts';

/** Throw from route handlers; converted to `{ error: { code, message, details } }` with the status. */
export class HttpError extends Error {
  override name = 'HttpError';
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: unknown;
  constructor(status: number, code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message = 'Bad request', details?: unknown) => new HttpError(400, 'bad_request', message, details);
export const unauthorized = (message = 'Login required') => new HttpError(401, 'unauthorized', message);
export const forbidden = (message = 'Permission denied') => new HttpError(403, 'forbidden', message);
export const notFound = (message = 'Not found') => new HttpError(404, 'not_found', message);
export const conflict = (message = 'Konflikt', details?: unknown) => new HttpError(409, 'conflict', message, details);

export class ServiceUnavailableError extends Error {
  override name = 'ServiceUnavailableError';
  readonly service: string;
  constructor(service: string) {
    super(`Service "${service}" is not available (the module was not loaded)`);
    this.service = service;
  }
}

/** Codes and Polish messages for client errors raised by Fastify itself (body parsing, rate limit, …), by status. */
const FRAMEWORK_ERRORS: Readonly<Record<number, { code: ApiErrorCode; message: string }>> = {
  400: { code: 'validation_failed', message: 'Invalid request data' },
  401: { code: 'unauthorized', message: 'Login required' },
  403: { code: 'forbidden', message: 'Permission denied' },
  404: { code: 'not_found', message: 'Not found' },
  413: { code: 'payload_too_large', message: 'The request is too large' },
  415: { code: 'unsupported_media_type', message: 'Unsupported request content type' },
  429: { code: 'rate_limited', message: 'Too many requests; try again in a moment' },
};

const GENERIC_CLIENT_ERROR = { code: 'bad_request', message: 'Bad request' } as const satisfies { code: ApiErrorCode; message: string };

export interface SerializedApiError {
  status: number;
  body: ApiErrorBody;
  /** true when the error is unexpected and should be logged */
  unexpected: boolean;
}

const clientStatus = (err: Error): number | null => {
  const status: unknown = 'statusCode' in err ? err.statusCode : undefined;
  return typeof status === 'number' && status >= 400 && status < 500 ? status : null;
};

/** The one mapping from a thrown value to the wire error (status + `ApiErrorBody`). */
export function toApiError(err: unknown, opts: { exposeInternal: boolean }): SerializedApiError {
  if (err instanceof HttpError) return { status: err.status, body: apiErrorBody(err.code, err.message, err.details), unexpected: false };
  if (err instanceof ZodError) return { status: 400, body: apiErrorBody('validation_failed', 'Invalid data', err.issues), unexpected: false };
  if (err instanceof ServiceUnavailableError) return { status: 503, body: apiErrorBody('service_unavailable', err.message), unexpected: false };
  if (err instanceof Error) {
    const status = clientStatus(err);
    if (status !== null) {
      const known = FRAMEWORK_ERRORS[status] ?? GENERIC_CLIENT_ERROR;
      return { status, body: apiErrorBody(known.code, known.message), unexpected: false };
    }
  }
  const message = opts.exposeInternal && err instanceof Error && err.message ? err.message : 'Server error';
  return { status: 500, body: apiErrorBody('internal', message), unexpected: true };
}
