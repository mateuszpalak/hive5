import { ZodError } from 'zod';
import { apiErrorBody, renderServerMessage, sm, type ApiErrorBody, type ApiErrorCode, type Localizable, type ServerMessage } from '@hive/contracts';

/**
 * Throw from route handlers; converted to `{ error: { code, message, details, key, params } }` with
 * the status. PLQ-485 (D42): pass a message key (`sm('runNotFound')`) so the web shows the error in
 * the person's language; `message` is its English text. A plain string (an upstream error, text
 * the server does not own) is sent as it is.
 */
export class HttpError extends Error {
  override name = 'HttpError';
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: unknown;
  /** the message key and params, when the message is one of ours */
  readonly ref: ServerMessage | null;
  constructor(status: number, code: ApiErrorCode, message: Localizable, details?: unknown) {
    super(typeof message === 'string' ? message : renderServerMessage('en', message));
    this.status = status;
    this.code = code;
    this.details = details;
    this.ref = typeof message === 'string' ? null : message;
  }
}

export const badRequest = (message: Localizable = sm('badRequest'), details?: unknown) => new HttpError(400, 'bad_request', message, details);
export const unauthorized = (message: Localizable = sm('loginRequired')) => new HttpError(401, 'unauthorized', message);
export const forbidden = (message: Localizable = sm('permissionDenied')) => new HttpError(403, 'forbidden', message);
export const notFound = (message: Localizable = sm('notFound')) => new HttpError(404, 'not_found', message);
export const conflict = (message: Localizable = sm('conflictGeneric'), details?: unknown) => new HttpError(409, 'conflict', message, details);
/** PLQ-631 (D89): a write to an archived project (archived projects are read-only until restored) */
export const projectArchived = () => new HttpError(409, 'project_archived', sm('projectArchived'));

export class ServiceUnavailableError extends Error {
  override name = 'ServiceUnavailableError';
  readonly service: string;
  constructor(service: string) {
    super(renderServerMessage('en', sm('serviceNotAvailable', { service })));
    this.service = service;
  }
}

/** Codes and messages for client errors raised by Fastify itself (body parsing, rate limit, …), by status. */
const FRAMEWORK_ERRORS: Readonly<Record<number, { code: ApiErrorCode; message: ServerMessage }>> = {
  400: { code: 'validation_failed', message: sm('invalidRequestData') },
  401: { code: 'unauthorized', message: sm('loginRequired') },
  403: { code: 'forbidden', message: sm('permissionDenied') },
  404: { code: 'not_found', message: sm('notFound') },
  413: { code: 'payload_too_large', message: sm('requestTooLarge') },
  415: { code: 'unsupported_media_type', message: sm('unsupportedContentType') },
  429: { code: 'rate_limited', message: sm('tooManyRequests') },
};

const GENERIC_CLIENT_ERROR: { code: ApiErrorCode; message: ServerMessage } = { code: 'bad_request', message: sm('badRequest') };

/** The wire body of an error whose message is one of ours (English text plus its key). */
const keyedBody = (code: ApiErrorCode, message: ServerMessage, details?: unknown): ApiErrorBody => apiErrorBody(code, renderServerMessage('en', message), details, message);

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
  if (err instanceof HttpError) return { status: err.status, body: apiErrorBody(err.code, err.message, err.details, err.ref ?? undefined), unexpected: false };
  if (err instanceof ZodError) return { status: 400, body: keyedBody('validation_failed', sm('invalidData'), err.issues), unexpected: false };
  if (err instanceof ServiceUnavailableError) return { status: 503, body: keyedBody('service_unavailable', sm('serviceNotAvailable', { service: err.service })), unexpected: false };
  if (err instanceof Error) {
    const status = clientStatus(err);
    if (status !== null) {
      const known = FRAMEWORK_ERRORS[status] ?? GENERIC_CLIENT_ERROR;
      return { status, body: keyedBody(known.code, known.message), unexpected: false };
    }
  }
  if (opts.exposeInternal && err instanceof Error && err.message) return { status: 500, body: apiErrorBody('internal', err.message), unexpected: true };
  return { status: 500, body: keyedBody('internal', sm('serverError')), unexpected: true };
}
