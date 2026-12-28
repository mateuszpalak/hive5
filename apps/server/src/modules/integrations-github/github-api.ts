import type { z } from 'zod';
import type { JsonObject } from '@hive/contracts';

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TIMEOUT_MS = 10_000;

export const validRepo = (repo: string): boolean => REPO_RE.test(repo) && !repo.split('/').some((part) => part === '.' || part === '..');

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

export interface GithubApi {
  get<S extends z.ZodType>(repo: string, path: string, schema: S): Promise<z.output<S>>;
}

export function githubApi(settings: JsonObject | null, fetchImpl: typeof fetch): GithubApi | null {
  const token = typeof settings?.['token'] === 'string' ? settings['token'] : '';
  if (!token) return null;
  const apiUrl = (typeof settings?.['apiUrl'] === 'string' && settings['apiUrl'] ? settings['apiUrl'] : 'https://api.github.com').replace(/\/+$/, '');
  return {
    async get(repo, path, schema) {
      const res = await fetchImpl(`${apiUrl}/repos/${repo}${path}`, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'hive5',
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new GithubResponseError(res.status === 404 ? `Not found on GitHub (${repo})` : `GitHub responded ${res.status}`, res);
      const parsed = schema.safeParse(await res.json());
      if (!parsed.success) throw new Error('GitHub answered with an unexpected format');
      return parsed.data;
    },
  };
}
