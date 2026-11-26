/** Throw from route handlers; converted to `{ error: { code, message, details } }` with the status. */
export class HttpError extends Error {
  override name = 'HttpError';
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message = 'Niepoprawne żądanie', details?: unknown) =>
  new HttpError(400, 'bad_request', message, details);
export const unauthorized = (message = 'Wymagane logowanie') => new HttpError(401, 'unauthorized', message);
export const forbidden = (message = 'Brak uprawnień') => new HttpError(403, 'forbidden', message);
export const notFound = (message = 'Nie znaleziono') => new HttpError(404, 'not_found', message);
export const conflict = (message = 'Konflikt', details?: unknown) => new HttpError(409, 'conflict', message, details);

export class ServiceUnavailableError extends Error {
  override name = 'ServiceUnavailableError';
  readonly service: string;
  constructor(service: string) {
    super(`Serwis "${service}" nie jest dostępny (moduł nie został załadowany)`);
    this.service = service;
  }
}
