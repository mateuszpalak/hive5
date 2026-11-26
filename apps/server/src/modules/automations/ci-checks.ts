import type { Id, JsonObject } from '@hive/contracts';

/**
 * CI status of a commit on GitHub (PLAN §15.1 p.12 — „wymagane checki CI” on workflow gates).
 *
 * Read-only and server-side: uses the org's GitHub integration token (never sent to the client)
 * and merges the two GitHub mechanisms — check runs (GitHub Actions, apps) and commit statuses
 * (older CI integrations). A check name matches the check run `name` or the status `context`.
 */

export type { CiCheck, CiCheckState, CiChecksQuery, CiChecksResult } from '@hive/contracts';
import type { CiCheck, CiCheckState, CiChecksQuery, CiChecksResult } from '@hive/contracts';

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const validRepo = (repo: string) => REPO_RE.test(repo) && !repo.split('/').some((part) => part === '.' || part === '..');
const TIMEOUT_MS = 10_000;

interface CheckRun {
  name: string;
  status: string;
  conclusion: string | null;
  html_url?: string | null;
}

interface CommitStatus {
  context: string;
  state: string;
  target_url?: string | null;
}

export function checkRunState(run: Pick<CheckRun, 'status' | 'conclusion'>): CiCheckState {
  if (run.status !== 'completed') return 'pending';
  return run.conclusion === 'success' || run.conclusion === 'neutral' || run.conclusion === 'skipped' ? 'success' : 'failure';
}

export function commitStatusState(state: string): CiCheckState {
  if (state === 'success') return 'success';
  if (state === 'failure' || state === 'error') return 'failure';
  return 'pending';
}

/**
 * Merge check runs and statuses by name. When the same name appears more than once (re-runs),
 * GitHub lists the newest first: the first entry wins.
 */
export function mergeChecks(runs: readonly CheckRun[], statuses: readonly CommitStatus[]): CiCheck[] {
  const out = new Map<string, CiCheck>();
  for (const r of runs) {
    const key = r.name.toLowerCase();
    if (!out.has(key)) out.set(key, { name: r.name, state: checkRunState(r), url: r.html_url ?? null });
  }
  for (const s of statuses) {
    const key = s.context.toLowerCase();
    if (!out.has(key)) out.set(key, { name: s.context, state: commitStatusState(s.state), url: s.target_url ?? null });
  }
  return [...out.values()];
}

export async function fetchCiChecks(
  settings: JsonObject | null,
  query: Omit<CiChecksQuery, 'repo'> & { repo: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<CiChecksResult> {
  const token = typeof settings?.['token'] === 'string' ? settings['token'] : '';
  const repo = query.repo ?? null;
  if (!token) return { configured: false, repo, ref: query.ref ?? null, checks: [] };
  if (!repo || !validRepo(repo)) return { configured: true, repo, ref: query.ref ?? null, checks: [], ...(repo ? { error: `Nieprawidłowe repozytorium: ${repo}` } : {}) };
  const apiUrl = (typeof settings?.['apiUrl'] === 'string' && settings['apiUrl'] ? settings['apiUrl'] : 'https://api.github.com').replace(/\/+$/, '');
  const get = async <T>(path: string): Promise<T> => {
    const res = await fetchImpl(`${apiUrl}${path}`, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'hive5',
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 404) throw new Error(`Nie znaleziono w GitHub (${repo})`);
    if (!res.ok) throw new Error(`GitHub odpowiedział ${res.status}`);
    return (await res.json()) as T;
  };
  let ref = query.ref ?? null;
  try {
    if (!ref && query.pullNumber) {
      const pr = await get<{ head?: { sha?: string } }>(`/repos/${repo}/pulls/${query.pullNumber}`);
      ref = pr.head?.sha ?? null;
    }
    if (!ref) return { configured: true, repo, ref: null, checks: [] };
    const enc = encodeURIComponent(ref);
    const [runs, status] = await Promise.all([
      get<{ check_runs?: CheckRun[] }>(`/repos/${repo}/commits/${enc}/check-runs?per_page=100`),
      get<{ statuses?: CommitStatus[] }>(`/repos/${repo}/commits/${enc}/status?per_page=100`),
    ]);
    return { configured: true, repo, ref, checks: mergeChecks(runs.check_runs ?? [], status.statuses ?? []) };
  } catch (err) {
    const message = err instanceof Error ? (err.name === 'TimeoutError' ? 'Przekroczono czas oczekiwania na GitHub' : err.message) : String(err);
    return { configured: true, repo, ref, checks: [], error: message };
  }
}
