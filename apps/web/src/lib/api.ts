import { ORG_HEADER } from '@hive/contracts';
import { platform } from '@/platform';
import { errorCodeMessage, parseApiError, type ErrorCode } from './api-errors';
import { serverSupports } from './server-contract';

/** Error thrown by `api.*` for non-2xx responses. */
export class ApiError extends Error {
  override name = 'ApiError';
  readonly status: number;
  /** closed code: `unknown` when a newer server sent a code this client does not know (see `rawCode`) */
  readonly code: ErrorCode;
  readonly rawCode: string | null;
  readonly details: unknown;
  constructor(status: number, code: ErrorCode, message: string, details?: unknown, rawCode: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.rawCode = rawCode;
    this.details = details;
  }

  /** Build from a failed response: status plus its (untrusted) JSON body. */
  static fromResponse(status: number, data: unknown): ApiError {
    const parsed = parseApiError(status, data);
    return new ApiError(status, parsed.code, parsed.message, parsed.details, parsed.rawCode);
  }
}

let currentOrgId: string | null = null;
const unauthorizedListeners = new Set<() => void>();

/** Set by the session provider; sent as `x-hive-org` on every request. */
export function setApiOrg(orgId: string | null): void {
  currentOrgId = orgId;
}

export function onUnauthorized(fn: () => void): () => void {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | null | undefined>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** skip the x-hive-org header */
  noOrg?: boolean;
}

export function apiUrl(path: string, query?: RequestOptions['query']): string {
  const base = platform.serverUrl();
  const url = new URL(path, base || window.location.origin);
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  return base ? url.toString() : `${url.pathname}${url.search}`;
}

async function request<T>(method: string, path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json', ...opts.headers };
  const token = platform.token();
  if (token) headers['authorization'] = `Bearer ${token}`;
  if (currentOrgId && !opts.noOrg) headers[ORG_HEADER] = currentOrgId;
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(apiUrl(path, opts.query), {
      method,
      headers,
      body: payload ?? null,
      credentials: platform.isNative ? 'omit' : 'include',
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw await networkError(method, path);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data: unknown = text ? safeJson(text) : undefined;
  if (!res.ok) {
    if (res.status === 401) unauthorizedListeners.forEach((fn) => fn());
    throw ApiError.fromResponse(res.status, data);
  }
  return data as T;
}

const HEALTH_PATH = '/api/health';

/**
 * fetch() rejects without a response both when the server is unreachable and when the webview
 * blocks the request (e.g. a failed CORS preflight for PUT/PATCH/DELETE in the desktop app).
 * A quick health check tells the two apart, so a reachable server isn't reported as "no connection".
 */
async function networkError(method: string, path: string): Promise<ApiError> {
  const offline = new ApiError(0, 'network', errorCodeMessage('network'));
  if (path === HEALTH_PATH) return offline;
  try {
    const res = await fetch(apiUrl(HEALTH_PATH), { method: 'GET', credentials: 'omit', signal: AbortSignal.timeout(3000) });
    if (!res.ok) return offline;
  } catch {
    return offline;
  }
  // PLQ-421: a server that says it lacks `cors-methods` blocks PUT/PATCH/DELETE from the desktop app
  if (serverSupports('cors-methods') === false && method !== 'GET' && method !== 'POST')
    return new ApiError(0, 'blocked', `Ten serwer Hive5 nie przyjmuje żądań ${method} z aplikacji desktopowej. Poproś administratora o aktualizację serwera.`);
  return new ApiError(0, 'blocked', `Serwer Hive5 odpowiada, ale żądanie ${method} ${path.split('?')[0]} zostało zablokowane. Sprawdź, czy serwer jest zaktualizowany.`);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Typed JSON client for the Hive5 server. Handles base URL (desktop), auth (cookie or bearer),
 * current org header and error mapping.
 *
 *   const { projects } = await api.get<ProjectsResponse>('/api/projects');
 */
export const api = {
  get: <T>(path: string, opts?: RequestOptions) => request<T>('GET', path, undefined, opts),
  post: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>('POST', path, body ?? {}, opts),
  put: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>('PUT', path, body ?? {}, opts),
  patch: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>('PATCH', path, body ?? {}, opts),
  delete: <T>(path: string, opts?: RequestOptions) => request<T>('DELETE', path, undefined, opts),
};
