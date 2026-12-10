import { ZodType, type output } from 'zod';
import { orgModules } from './org-modules';
import { API_CONTRACT_REVISION, contractIssues, LOCALE_HEADER, ORG_HEADER, type ContractIssue } from '@hive/contracts';
import { platform } from '@/platform';
import { contractErrorMessage as contractErrorText, errorCodeMessage, parseApiError, type ErrorCode } from './api-errors';
import { getLocale } from './i18n';
import { libMessages } from './messages';
import { reportContractMismatch, serverContract, serverSupports } from './server-contract';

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

export { contractErrorText as contractErrorMessage };

/**
 * PLQ-422: a 2xx response that does not match its `@hive/contracts` schema. Thrown at the client
 * boundary (instead of a crash deeper in the UI); an `ApiError` so every error state shows it.
 */
export class ContractError extends ApiError {
  override name = 'ContractError';
  /** `GET /api/me` (no query string) */
  readonly endpoint: string;
  readonly issues: readonly ContractIssue[];
  /** the server's `contractRevision` (null = not known yet) and this client's */
  readonly serverRevision: number | null;
  readonly clientRevision: number;
  /** from /api/health (null = not known yet) */
  readonly serverVersion: string | null;
  constructor(init: { status: number; endpoint: string; issues: readonly ContractIssue[]; serverRevision: number | null; serverVersion: string | null }) {
    super(init.status, 'contract_mismatch', contractErrorMessage(init.endpoint, init.serverRevision, init.serverVersion), { endpoint: init.endpoint, issues: init.issues });
    this.endpoint = init.endpoint;
    this.issues = init.issues;
    this.serverRevision = init.serverRevision;
    this.clientRevision = API_CONTRACT_REVISION;
    this.serverVersion = init.serverVersion;
  }
}

function contractErrorMessage(endpoint: string, serverRevision: number | null, serverVersion: string | null): string {
  const { t } = libMessages;
  return t('api.contractDetails', {
    message: contractErrorText(),
    endpoint,
    revision: serverRevision ?? t('unknown'),
    version: serverVersion ? ` (Hive5 ${serverVersion})` : '',
    client: API_CONTRACT_REVISION,
  });
}

function contractError(status: number, method: string, path: string, issues: ContractIssue[]): ContractError {
  const err = new ContractError({ status, endpoint: `${method} ${path.split('?')[0]}`, issues, serverRevision: serverContract.get()?.revision ?? null, serverVersion: serverContract.version() });
  console.warn(`[hive5] ${err.endpoint}: response does not match the contract`, err.issues);
  reportContractMismatch({ endpoint: err.endpoint, message: err.message });
  return err;
}

let currentOrgId: string | null = null;
const unauthorizedListeners = new Set<() => void>();

/** Set by the session provider; sent as `x-hive-org` on every request. */
export function setApiOrg(orgId: string | null): void {
  currentOrgId = orgId;
  // PLQ-639 (D86): the modules switched off are read for this org
  orgModules.setCurrentOrg(orgId);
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
  /** let the request finish while the page unloads (`fetch` keepalive, small bodies only) */
  keepalive?: boolean;
}

export function apiUrl(path: string, query?: RequestOptions['query']): string {
  const base = platform.serverUrl();
  const url = new URL(path, base || window.location.origin);
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  return base ? url.toString() : `${url.pathname}${url.search}`;
}

async function request(method: string, path: string, body: unknown, opts: RequestOptions = {}, schema?: ZodType): Promise<unknown> {
  const headers: Record<string, string> = { accept: 'application/json', ...opts.headers };
  const token = platform.token();
  if (token) headers['authorization'] = `Bearer ${token}`;
  if (currentOrgId && !opts.noOrg) headers[ORG_HEADER] = currentOrgId;
  // PLQ-490 (D42): cards the server writes per request (Dashboard, Inbox) follow the language shown now
  headers[LOCALE_HEADER] = getLocale();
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
      ...(opts.keepalive ? { keepalive: true } : {}),
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw await networkError(method, path);
  }
  if (res.status === 204 && !schema) return undefined;
  const text = res.status === 204 ? '' : await res.text();
  const data: unknown = text ? safeJson(text) : undefined;
  if (!res.ok) {
    if (res.status === 401) unauthorizedListeners.forEach((fn) => fn());
    throw ApiError.fromResponse(res.status, data);
  }
  if (!schema) return data;
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw contractError(res.status, method, path, contractIssues(parsed.error));
  return parsed.data;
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
  if (serverSupports('cors-methods') === false && method !== 'GET' && method !== 'POST') return new ApiError(0, 'blocked', libMessages.t('api.blockedMethod', { method }));
  return new ApiError(0, 'blocked', libMessages.t('api.blockedPath', { method, path: path.split('?')[0] ?? path }));
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function isSchema(value: unknown): value is ZodType {
  return value instanceof ZodType;
}

type SchemaOrOpts = ZodType | RequestOptions | undefined;

function send(method: string, path: string, body: unknown, schemaOrOpts: SchemaOrOpts, opts: RequestOptions | undefined): Promise<unknown> {
  return isSchema(schemaOrOpts) ? request(method, path, body, opts, schemaOrOpts) : request(method, path, body, schemaOrOpts);
}

/** validated: the body is parsed with a `@hive/contracts` schema; a mismatch throws `ContractError` */
function get<S extends ZodType>(path: string, schema: S, opts?: RequestOptions): Promise<output<S>>;
/** unchecked escape hatch for endpoints without a schema yet (`T` is trusted, not checked) */
function get<T>(path: string, opts?: RequestOptions): Promise<T>;
function get(path: string, schemaOrOpts?: SchemaOrOpts, opts?: RequestOptions): Promise<unknown> {
  return send('GET', path, undefined, schemaOrOpts, opts);
}

function del<S extends ZodType>(path: string, schema: S, opts?: RequestOptions): Promise<output<S>>;
function del<T>(path: string, opts?: RequestOptions): Promise<T>;
function del(path: string, schemaOrOpts?: SchemaOrOpts, opts?: RequestOptions): Promise<unknown> {
  return send('DELETE', path, undefined, schemaOrOpts, opts);
}

interface WithBody {
  <S extends ZodType>(path: string, body: unknown, schema: S, opts?: RequestOptions): Promise<output<S>>;
  <T>(path: string, body?: unknown, opts?: RequestOptions): Promise<T>;
}

function withBody(method: 'POST' | 'PUT' | 'PATCH'): WithBody {
  function call<S extends ZodType>(path: string, body: unknown, schema: S, opts?: RequestOptions): Promise<output<S>>;
  function call<T>(path: string, body?: unknown, opts?: RequestOptions): Promise<T>;
  function call(path: string, body?: unknown, schemaOrOpts?: SchemaOrOpts, opts?: RequestOptions): Promise<unknown> {
    return send(method, path, body ?? {}, schemaOrOpts, opts);
  }
  return call;
}

/**
 * Typed JSON client for the Hive5 server. Handles base URL (desktop), auth (cookie or bearer),
 * current org header and error mapping. Pass a response schema from `@hive/contracts` to validate:
 *
 *   const me = await api.get('/api/me', meResponseSchema);                 // validated, typed from the schema
 *   const { projects } = await api.get<ProjectsResponse>('/api/projects'); // unchecked (not migrated yet)
 */
export const api = { get, post: withBody('POST'), put: withBody('PUT'), patch: withBody('PATCH'), delete: del };
