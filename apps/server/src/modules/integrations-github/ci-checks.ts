import { z } from 'zod';
import type { CiCheck, CiCheckState, CiChecksQuery, CiChecksResult, JsonObject } from '@hive/contracts';
import { githubClient, tokenOf, validRepo } from './client.ts';

const checkRunSchema = z.object({ name: z.string(), status: z.string(), conclusion: z.string().nullable(), html_url: z.string().nullish() });
type CheckRun = z.output<typeof checkRunSchema>;

const commitStatusSchema = z.object({ context: z.string(), state: z.string(), target_url: z.string().nullish() });
type CommitStatus = z.output<typeof commitStatusSchema>;

const pullSchema = z.object({ head: z.object({ sha: z.string() }).partial().optional() });
const commitSchema = z.object({ sha: z.string(), commit: z.object({ tree: z.object({ sha: z.string() }) }) });
const checkRunsSchema = z.object({ check_runs: z.array(z.unknown()).optional() });
const statusesSchema = z.object({ statuses: z.array(z.unknown()).optional() });

function validItems<S extends z.ZodType>(schema: S, items: readonly unknown[] | undefined): z.output<S>[] {
  return (items ?? []).flatMap((item) => {
    const parsed = schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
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

export async function fetchCiChecks(settings: JsonObject | null, query: Omit<CiChecksQuery, 'repo'> & { repo: string | null }, fetchImpl: typeof fetch): Promise<CiChecksResult> {
  const repo = query.repo ?? null;
  if (!settings || !tokenOf(settings)) return { configured: false, repo, ref: query.ref ?? null, checks: [] };
  if (!repo || !validRepo(repo)) return { configured: true, repo, ref: query.ref ?? null, checks: [], ...(repo ? { error: `Invalid repository: ${repo}` } : {}) };
  const { get } = githubClient(settings, fetchImpl);
  let ref = query.ref ?? null;
  try {
    if (!ref && query.pullNumber) {
      const pr = await get(repo, `/repos/${repo}/pulls/${query.pullNumber}`, pullSchema);
      ref = pr.head?.sha ?? null;
    }
    if (!ref) return { configured: true, repo, ref: null, checks: [] };
    const commit = query.withTree ? await get(repo, `/repos/${repo}/commits/${encodeURIComponent(ref)}`, commitSchema) : null;
    if (commit) ref = commit.sha;
    const enc = encodeURIComponent(ref);
    const [runs, status] = await Promise.all([
      get(repo, `/repos/${repo}/commits/${enc}/check-runs?per_page=100`, checkRunsSchema),
      get(repo, `/repos/${repo}/commits/${enc}/status?per_page=100`, statusesSchema),
    ]);
    return {
      configured: true,
      repo,
      ref,
      checks: mergeChecks(validItems(checkRunSchema, runs.check_runs), validItems(commitStatusSchema, status.statuses)),
      ...(commit ? { treeSha: commit.commit.tree.sha } : {}),
    };
  } catch (err) {
    const message = err instanceof Error ? (err.name === 'TimeoutError' ? 'Waiting for GitHub timed out' : err.message) : String(err);
    return { configured: true, repo, ref, checks: [], error: message };
  }
}
