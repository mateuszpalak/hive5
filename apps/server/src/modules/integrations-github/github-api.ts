import type { z } from 'zod';
import type { JsonObject } from '@hive/contracts';

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TIMEOUT_MS = 10_000;

export const validRepo = (repo: string): boolean => REPO_RE.test(repo) && !repo.split('/').some((part) => part === '.' || part === '..');

export const githubToken = (settings: JsonObject | null): string => (typeof settings?.['token'] === 'string' ? settings['token'] : '');

export function githubGet(input: { settings: JsonObject | null; token: string; repo: string; fetchImpl: typeof fetch }) {
  const { settings, token, repo, fetchImpl } = input;
  const apiUrl = (typeof settings?.['apiUrl'] === 'string' && settings['apiUrl'] ? settings['apiUrl'] : 'https://api.github.com').replace(/\/+$/, '');
  return async <S extends z.ZodType>(path: string, schema: S): Promise<z.output<S>> => {
    const res = await fetchImpl(`${apiUrl}${path}`, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'hive5',
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 404) throw new Error(`Not found on GitHub (${repo})`);
    if (!res.ok) throw new Error(`GitHub responded ${res.status}`);
    const parsed = schema.safeParse(await res.json());
    if (!parsed.success) throw new Error('GitHub answered with an unexpected format');
    return parsed.data;
  };
}
