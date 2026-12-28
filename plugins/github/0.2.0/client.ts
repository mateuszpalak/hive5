import { z } from 'zod';

export class GitHubError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

export interface GitHubClientOptions {
  token: string;
  apiUrl: string;
  fetch: typeof fetch;
  signal?: AbortSignal;
}

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export class GitHubClient {
  readonly #opts: GitHubClientOptions;

  constructor(opts: GitHubClientOptions) {
    this.#opts = { ...opts, apiUrl: opts.apiUrl.replace(/\/+$/, '') };
  }

  async request(method: string, path: string, init: { body?: unknown; accept?: string; query?: Record<string, string | number> } = {}): Promise<{ data: unknown; headers: Headers }> {
    const url = new URL(`${this.#opts.apiUrl}${path}`);
    for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, String(v));
    const headers: Record<string, string> = {
      accept: init.accept ?? 'application/vnd.github+json',
      authorization: `Bearer ${this.#opts.token}`,
      'x-github-api-version': '2022-11-28',
      'user-agent': 'Hive-GitHub-Integration',
    };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    const res = await this.#opts.fetch(url, {
      method,
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      ...(this.#opts.signal ? { signal: this.#opts.signal } : {}),
    });
    const text = await res.text();
    if (!res.ok) {
      const parsed = errorBodySchema.safeParse(parseJson(text));
      const message = (parsed.success ? [parsed.data.message, ...(parsed.data.errors ?? []).map((e) => e.message)].filter(Boolean).join('; ') : '') || text.slice(0, 300);
      throw new GitHubError(res.status, `GitHub API ${res.status}: ${message || res.statusText}`);
    }
    const isJson = (res.headers.get('content-type') ?? '').includes('json');
    return { data: isJson && text ? parseJson(text) : text, headers: res.headers };
  }

  async get<S extends z.ZodType>(path: string, schema: S, query?: Record<string, string | number>): Promise<z.output<S>> {
    return answer(schema, (await this.request('GET', path, query ? { query } : {})).data, path);
  }

  async list<S extends z.ZodType>(path: string, itemSchema: S, query?: Record<string, string | number>): Promise<z.output<S>[]> {
    return validItems(itemSchema, answer(itemList, (await this.request('GET', path, query ? { query } : {})).data, path));
  }

  async pages<S extends z.ZodType>(path: string, field: string, itemSchema: S, query: Record<string, string | number> = {}, maxPages = 5): Promise<z.output<S>[]> {
    const items: z.output<S>[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const body = await this.get(path, z.looseObject({ [field]: itemList }), { ...query, per_page: PAGE_SIZE, page });
      const pageItems = itemList.parse(body[field]);
      items.push(...validItems(itemSchema, pageItems));
      if (pageItems.length < PAGE_SIZE) return items;
    }
    throw new GitHubError(502, `GitHub API: too many results for ${path}`);
  }

  async post<S extends z.ZodType>(path: string, body: unknown, schema: S): Promise<z.output<S>> {
    return answer(schema, (await this.request('POST', path, { body })).data, path);
  }

  async text(path: string, accept: string): Promise<string> {
    return answer(z.string(), (await this.request('GET', path, { accept })).data, path);
  }

  async paginate<S extends z.ZodType>(path: string, itemSchema: S, maxPages = 30): Promise<{ items: z.output<S>[]; truncated: boolean }> {
    const items: z.output<S>[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const { data, headers } = await this.request('GET', path, { query: { per_page: PAGE_SIZE, page } });
      const pageItems = answer(itemList, data, path);
      items.push(...validItems(itemSchema, pageItems));
      const link = headers.get('link') ?? '';
      if (pageItems.length < PAGE_SIZE || !link.includes('rel="next"')) return { items, truncated: false };
    }
    return { items, truncated: true };
  }
}

const PAGE_SIZE = 100;
const itemList = z.array(z.unknown());
const errorBodySchema = z.looseObject({ message: z.string().optional(), errors: z.array(z.looseObject({ message: z.string().optional() })).optional() });

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function answer<S extends z.ZodType>(schema: S, data: unknown, path: string): z.output<S> {
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new GitHubError(502, `GitHub API: unexpected answer format for ${path}`);
  return parsed.data;
}

function validItems<S extends z.ZodType>(schema: S, items: readonly unknown[]): z.output<S>[] {
  return items.flatMap((item) => {
    const parsed = schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}
