import { z } from 'zod';
import type { JsonObject } from '@hive/contracts';

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const validRepo = (repo: string) => REPO_RE.test(repo) && !repo.split('/').some((part) => part === '.' || part === '..');
const TIMEOUT_MS = 10_000;

export interface GithubClient {
  request(path: string, init?: RequestInit): Promise<Response>;
  get<S extends z.ZodType>(repo: string, path: string, schema: S): Promise<z.output<S>>;
}

export class GithubResponseError extends Error {
  override name = 'GithubResponseError';
  readonly status: number;
  readonly rateLimited: boolean;

  constructor(message: string, res: Pick<Response, 'status' | 'headers'>) {
    super(message);
    this.status = res.status;
    this.rateLimited = res.status === 429 || res.headers.get('x-ratelimit-remaining') === '0' || res.headers.has('retry-after');
  }
}

export class GithubNotFound extends GithubResponseError {}

export function tokenOf(settings: JsonObject | null): string {
  return typeof settings?.['token'] === 'string' ? settings['token'] : '';
}

export function githubClient(settings: JsonObject, fetchImpl: typeof fetch): GithubClient {
  const apiUrl = (typeof settings['apiUrl'] === 'string' && settings['apiUrl'] ? settings['apiUrl'] : 'https://api.github.com').replace(/\/+$/, '');
  const request: GithubClient['request'] = (path, init) =>
    fetchImpl(`${apiUrl}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${tokenOf(settings)}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'hive5',
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  return {
    request,
    async get(repo, path, schema) {
      const res = await request(path);
      if (res.status === 404) throw new GithubNotFound(`Not found on GitHub (${repo})`, res);
      if (!res.ok) throw new GithubResponseError(`GitHub responded ${res.status}`, res);
      const parsed = schema.safeParse(await res.json());
      if (!parsed.success) throw new Error('GitHub answered with an unexpected format');
      return parsed.data;
    },
  };
}
