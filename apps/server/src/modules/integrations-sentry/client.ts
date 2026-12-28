import type { Id, IsoDate, JsonObject, SentryFailure } from '@hive/contracts';
import { z } from 'zod';
import { isModuleOn, type ModuleContext } from '../../sdk.ts';
import { MODULE_ID } from './mapping.ts';

const DEFAULT_URL = 'https://sentry.io';
const TIMEOUT_MS = 15_000;
const MIN_WAIT_MS = 60_000;
const MAX_WAIT_MS = 6 * 3_600_000;

const connectionSchema = z.object({
  authToken: z.string().trim().min(1),
  org: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_-]*$/i),
  baseUrl: z.string().trim().nullish(),
});

export class SentryReadError extends Error {
  override name = 'SentryReadError';
  readonly reason: SentryFailure;
  readonly retryAt: IsoDate | null;

  constructor(reason: SentryFailure, retryAt: IsoDate | null = null) {
    super(`Sentry could not be read: ${reason}`);
    this.reason = reason;
    this.retryAt = retryAt;
  }
}

export interface SentryClient {
  get<S extends z.ZodType>(path: string, query: Record<string, string>, schema: S): Promise<z.output<S>>;
  page(path: string, query?: Record<string, string>): string;
}

function retryAtOf(headers: Headers, now: number): IsoDate {
  const seconds = Number(headers.get('retry-after') ?? NaN);
  const resetAt = Number(headers.get('x-sentry-rate-limit-reset') ?? NaN) * 1000;
  const asked = Number.isFinite(seconds) ? seconds * 1000 : Number.isFinite(resetAt) ? resetAt - now : MIN_WAIT_MS;
  return new Date(now + Math.min(Math.max(asked, MIN_WAIT_MS), MAX_WAIT_MS)).toISOString();
}

export function sentryClient(settings: JsonObject, fetchImpl: typeof fetch): SentryClient | null {
  const parsed = connectionSchema.safeParse(settings);
  if (!parsed.success) return null;
  const { authToken, org } = parsed.data;
  const base = `${(parsed.data.baseUrl || DEFAULT_URL).replace(/\/+$/, '')}`;
  const urlOf = (prefix: string, path: string, query: Record<string, string>) => {
    const search = new URLSearchParams(query).toString();
    return `${base}${prefix}/organizations/${org}/${path}${search ? `?${search}` : ''}`;
  };
  return {
    page: (path, query = {}) => urlOf('', path, query),
    async get(path, query, schema) {
      const res = await fetchImpl(urlOf('/api/0', path, query), {
        headers: { authorization: `Bearer ${authToken}`, accept: 'application/json', 'user-agent': 'Hive-Sentry-Integration' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }).catch(() => {
        throw new SentryReadError('failed');
      });
      if (!res.ok) {
        await res.body?.cancel();
        if (res.status === 429) throw new SentryReadError('rate_limited', retryAtOf(res.headers, Date.now()));
        throw new SentryReadError(res.status === 401 || res.status === 403 ? 'no_permission' : 'failed');
      }
      const body = schema.safeParse(await res.json().catch(() => null));
      if (!body.success) throw new SentryReadError('failed');
      return body.data;
    },
  };
}

export async function connectedSentry(ctx: ModuleContext, orgId: Id): Promise<SentryClient | null> {
  if (!(await isModuleOn(ctx, orgId, MODULE_ID))) return null;
  const app = await ctx.services.optional('apps')?.appSettings(orgId, 'sentry');
  return app?.enabled ? sentryClient(app.settings, ctx.appFetch) : null;
}
