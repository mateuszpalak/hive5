import { z } from 'zod';
import type { GithubFailedCheck, GithubPullReads, Id, JsonObject } from '@hive/contracts';
import { checkRunState } from './ci-checks.ts';
import { githubClient, GithubNotFound, tokenOf, validRepo, type GithubClient } from './client.ts';
import { failedPart, withoutSecrets } from './failed-log.ts';

const MAX_LOGS = 3;
const MAX_FAILED_CHECKS = 20;
const MAX_LOG_BYTES = 8 * 1024 * 1024;
const MAX_SUMMARY_CHARS = 2_000;
const MAX_BODY_CHARS = 4_000;
const MAX_REVIEW_COMMENTS = 50;
const DOWNLOAD_TIMEOUT_MS = 20_000;
const WRITE_PERMISSIONS = new Set(['admin', 'maintain', 'write']);

const pullSchema = z.object({
  number: z.number().int(),
  html_url: z.string(),
  state: z.string(),
  mergeable: z.boolean().nullish(),
  head: z.object({ sha: z.string(), ref: z.string(), repo: z.object({ full_name: z.string() }).nullish() }),
  base: z.object({ ref: z.string(), repo: z.object({ default_branch: z.string() }) }),
});
const permissionSchema = z.object({ permission: z.string() });
const commitSchema = z.object({ commit: z.object({ committer: z.object({ date: z.string() }).nullish() }) });
const compareSchema = z.object({ status: z.string() });
const reviewSchema = z.object({ state: z.string(), body: z.string().nullish(), user: z.object({ login: z.string() }).nullish() });
const reviewCommentsSchema = z.array(z.object({ path: z.string(), line: z.number().int().nullish(), original_line: z.number().int().nullish(), body: z.string() }));
const checkRunsSchema = z.object({
  check_runs: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
      html_url: z.string().nullish(),
      output: z.object({ title: z.string().nullish(), summary: z.string().nullish() }).nullish(),
    }),
  ),
});
const statusesSchema = z.object({ statuses: z.array(z.object({ context: z.string(), state: z.string(), description: z.string().nullish(), target_url: z.string().nullish() })) });
type CheckRun = z.output<typeof checkRunsSchema>['check_runs'][number];

const jobIdOf = (url: string | null | undefined): string | null => /\/actions\/runs\/\d+\/job\/(\d+)$/.exec(url ?? '')?.[1] ?? null;

async function textUpTo(res: Response, maxBytes: number): Promise<string | null> {
  if (Number(res.headers.get('content-length') ?? 0) > maxBytes) {
    await res.body?.cancel();
    return null;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.byteLength;
    if (size > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createPullReads(deps: { settingsOf: (orgId: Id) => Promise<JsonObject | null>; fetch: typeof fetch }): GithubPullReads {
  async function clientFor(orgId: Id, repo: string): Promise<GithubClient> {
    const settings = await deps.settingsOf(orgId);
    if (!settings || !tokenOf(settings)) throw new Error('GitHub is not connected');
    if (!validRepo(repo)) throw new Error(`Invalid repository: ${repo}`);
    return githubClient(settings, deps.fetch);
  }

  async function jobLog(gh: GithubClient, repo: string, jobId: string): Promise<string | null> {
    const redirect = await gh.request(`/repos/${repo}/actions/jobs/${jobId}/logs`, { redirect: 'manual' });
    const location = redirect.headers.get('location');
    await redirect.body?.cancel();
    if (!location?.startsWith('https://')) return null;
    const res = await deps.fetch(location, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    const text = res.ok ? await textUpTo(res, MAX_LOG_BYTES) : null;
    return text ? failedPart(text) : null;
  }

  async function logOf(gh: GithubClient, repo: string, check: CheckRun): Promise<string | null> {
    const jobId = jobIdOf(check.html_url);
    const log = jobId ? await jobLog(gh, repo, jobId).catch(() => null) : null;
    if (log) return log;
    const summary = [check.output?.title, check.output?.summary].filter(Boolean).join('\n');
    return summary ? withoutSecrets(summary).slice(0, MAX_SUMMARY_CHARS) : null;
  }

  return {
    async pull(orgId, { repo, number }) {
      const pr = await (await clientFor(orgId, repo)).get(repo, `/repos/${repo}/pulls/${number}`, pullSchema);
      return {
        number: pr.number,
        url: pr.html_url,
        open: pr.state === 'open',
        headSha: pr.head.sha,
        headRef: pr.head.ref,
        headRepo: pr.head.repo?.full_name ?? null,
        baseRef: pr.base.ref,
        defaultBranch: pr.base.repo.default_branch,
        conflicts: typeof pr.mergeable === 'boolean' ? !pr.mergeable : null,
      };
    },

    async canWrite(orgId, { repo, login }) {
      const gh = await clientFor(orgId, repo);
      try {
        const { permission } = await gh.get(repo, `/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`, permissionSchema);
        return WRITE_PERMISSIONS.has(permission);
      } catch (err) {
        if (err instanceof GithubNotFound) return false;
        throw err;
      }
    },

    async committedAt(orgId, { repo, sha }) {
      const { commit } = await (await clientFor(orgId, repo)).get(repo, `/repos/${repo}/commits/${encodeURIComponent(sha)}`, commitSchema);
      return commit.committer?.date ?? null;
    },

    async isAhead(orgId, { repo, from, to }) {
      const { status } = await (await clientFor(orgId, repo)).get(repo, `/repos/${repo}/compare/${encodeURIComponent(from)}...${encodeURIComponent(to)}?per_page=1`, compareSchema);
      return status === 'ahead';
    },

    async review(orgId, { repo, number, reviewId }) {
      const gh = await clientFor(orgId, repo);
      const path = `/repos/${repo}/pulls/${number}/reviews/${reviewId}`;
      const [review, comments] = await Promise.all([gh.get(repo, path, reviewSchema), gh.get(repo, `${path}/comments?per_page=${MAX_REVIEW_COMMENTS}`, reviewCommentsSchema)]);
      return {
        state: review.state.toLowerCase(),
        author: review.user?.login ?? null,
        body: (review.body ?? '').slice(0, MAX_BODY_CHARS),
        comments: comments.map((c) => ({ path: c.path, line: c.line ?? c.original_line ?? null, body: c.body.slice(0, MAX_BODY_CHARS) })),
      };
    },

    async failedChecks(orgId, { repo, sha }) {
      const gh = await clientFor(orgId, repo);
      const ref = `/repos/${repo}/commits/${encodeURIComponent(sha)}`;
      const [{ check_runs: runs }, { statuses }] = await Promise.all([gh.get(repo, `${ref}/check-runs?per_page=100`, checkRunsSchema), gh.get(repo, `${ref}/status?per_page=100`, statusesSchema)]);
      const failed = runs.filter((r) => checkRunState(r) === 'failure').slice(0, MAX_FAILED_CHECKS);
      const logs = await Promise.all(failed.slice(0, MAX_LOGS).map((check) => logOf(gh, repo, check)));
      const fromRuns = failed.map((r, i): GithubFailedCheck => ({ name: r.name, conclusion: r.conclusion ?? 'failure', url: r.html_url ?? null, log: logs[i] ?? null }));
      const fromStatuses = statuses
        .filter((s) => s.state === 'failure' || s.state === 'error')
        .slice(0, MAX_FAILED_CHECKS)
        .map((s): GithubFailedCheck => ({ name: s.context, conclusion: s.state, url: s.target_url ?? null, log: s.description ? withoutSecrets(s.description) : null }));
      return [...fromRuns, ...fromStatuses];
    },
  };
}
