/** Minimal GitHub REST client (fetch-based, injectable for tests). */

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

  async request<T = unknown>(method: string, path: string, init: { body?: unknown; accept?: string; query?: Record<string, string | number> } = {}): Promise<{ data: T; headers: Headers }> {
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
      let message = text.slice(0, 300);
      try {
        const parsed = JSON.parse(text) as { message?: string; errors?: { message?: string }[] };
        message = [parsed.message, ...(parsed.errors ?? []).map((e) => e.message)].filter(Boolean).join(' — ') || message;
      } catch {
        /* not json */
      }
      throw new GitHubError(res.status, `GitHub API ${res.status}: ${message || res.statusText}`);
    }
    const isJson = (res.headers.get('content-type') ?? '').includes('json');
    return { data: (isJson && text ? JSON.parse(text) : text) as T, headers: res.headers };
  }

  async get<T = unknown>(path: string, query?: Record<string, string | number>): Promise<T> {
    return (await this.request<T>('GET', path, query ? { query } : {})).data;
  }

  async post<T = unknown>(path: string, body: unknown): Promise<T> {
    return (await this.request<T>('POST', path, { body })).data;
  }

  async text(path: string, accept: string): Promise<string> {
    return (await this.request<string>('GET', path, { accept })).data;
  }

  /** GET every page of a list endpoint (per_page=100), up to `maxPages`. */
  async paginate<T>(path: string, maxPages = 30): Promise<{ items: T[]; truncated: boolean }> {
    const items: T[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const { data, headers } = await this.request<T[]>('GET', path, { query: { per_page: 100, page } });
      items.push(...data);
      const link = headers.get('link') ?? '';
      if (data.length < 100 || !link.includes('rel="next"')) return { items, truncated: false };
    }
    return { items, truncated: true };
  }
}
