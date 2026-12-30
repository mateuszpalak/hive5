import { z } from 'zod';
import { MERGE_METHODS, type GithubMergeCandidate, type GithubMergeResult, type GithubMerges, type GithubMergeState, type MergeMethod, type PullRequestReviews } from '@hive/contracts';
import { connectedClient, type GithubClient, type GithubConnection } from './client.ts';
import { withoutSecrets } from './failed-log.ts';

const REVIEW_PAGE = 100;
const MAX_REVIEW_PAGES = 5;
const MAX_REASON_CHARS = 300;
const MAX_ON_BRANCH = 5;
const NO_PERMISSION_RE = /resource not accessible|must have (?:push|write|admin)/i;

const loginSchema = z.object({ login: z.string() });
const pullSchema = z.object({
  number: z.number().int(),
  html_url: z.string(),
  title: z.string(),
  state: z.enum(['open', 'closed']),
  draft: z.boolean().nullish(),
  mergeable: z.boolean().nullish(),
  mergeable_state: z.string().nullish(),
  merged_at: z.string().nullish(),
  merged_by: loginSchema.nullish(),
  merge_commit_sha: z.string().nullish(),
  requested_reviewers: z.array(loginSchema).nullish(),
  requested_teams: z.array(z.object({ name: z.string() })).nullish(),
  head: z.object({ sha: z.string(), ref: z.string(), repo: z.object({ full_name: z.string() }).nullish() }),
  base: z.object({ ref: z.string() }),
});
type Pull = z.output<typeof pullSchema>;
const repoSchema = z.object({
  allow_squash_merge: z.boolean().nullish(),
  allow_merge_commit: z.boolean().nullish(),
  allow_rebase_merge: z.boolean().nullish(),
  permissions: z.object({ push: z.boolean().nullish() }).nullish(),
});
type Repo = z.output<typeof repoSchema>;
const reviewsSchema = z.array(z.object({ state: z.string(), user: loginSchema.nullish() }));
const onBranchSchema = z.array(z.object({ number: z.number().int(), html_url: z.string(), head: z.object({ ref: z.string(), repo: z.object({ full_name: z.string() }).nullish() }) }));
const mergedSchema = z.object({ merged: z.literal(true), sha: z.string() });
const refusalSchema = z.object({ message: z.string() });

const MERGE_STATES: Readonly<Record<string, GithubMergeState>> = {
  clean: 'ready',
  has_hooks: 'ready',
  unstable: 'ready',
  blocked: 'blocked',
  behind: 'behind',
  dirty: 'conflicts',
  draft: 'draft',
};

function mergeStateOf(pull: Pull): GithubMergeState {
  if (pull.draft) return 'draft';
  if (pull.mergeable === false) return 'conflicts';
  return MERGE_STATES[pull.mergeable_state ?? ''] ?? 'checking';
}

const SETTING_OF = { squash: 'allow_squash_merge', merge: 'allow_merge_commit', rebase: 'allow_rebase_merge' } as const satisfies Record<MergeMethod, keyof Repo>;
const settingsVisibleOnlyWithWrite = (repo: Repo): boolean => MERGE_METHODS.some((m) => typeof repo[SETTING_OF[m]] === 'boolean');
const canWrite = (repo: Repo): boolean => repo.permissions?.push !== false && settingsVisibleOnlyWithWrite(repo);

async function reviewsOf(gh: GithubClient, repo: string, pull: Pull): Promise<PullRequestReviews> {
  const latest = new Map<string, string>();
  for (let page = 1; page <= MAX_REVIEW_PAGES; page++) {
    const reviews = await gh.get(repo, `/repos/${repo}/pulls/${pull.number}/reviews?per_page=${REVIEW_PAGE}&page=${page}`, reviewsSchema);
    for (const { state, user } of reviews) if (user && state !== 'COMMENTED' && state !== 'PENDING') latest.set(user.login, state);
    if (reviews.length < REVIEW_PAGE) break;
  }
  const withState = (wanted: string) => [...latest].filter(([, state]) => state === wanted).map(([login]) => login);
  return {
    approvedBy: withState('APPROVED'),
    changesRequestedBy: withState('CHANGES_REQUESTED'),
    waitingFor: [...(pull.requested_reviewers ?? []).map((r) => r.login), ...(pull.requested_teams ?? []).map((t) => t.name)],
  };
}

const tokenAccountOf = (gh: GithubClient, repo: string): Promise<string | null> =>
  gh.get(repo, '/user', loginSchema).then(
    (user) => user.login,
    () => null,
  );

async function refusalOf(res: Response): Promise<GithubMergeResult> {
  const parsed = refusalSchema.safeParse(await res.json().catch(() => null));
  const message = parsed.success ? withoutSecrets(parsed.data.message).slice(0, MAX_REASON_CHARS) : null;
  if (res.status === 409) return { status: 'refused', reason: 'head_moved', message };
  const lacksPermission = res.status === 401 || res.status === 404 || (res.status === 403 && NO_PERMISSION_RE.test(message ?? ''));
  return { status: 'refused', reason: lacksPermission ? 'no_permission' : 'not_allowed', message };
}

export function createMerges(connection: GithubConnection): GithubMerges {
  return {
    async candidate(orgId, { repo, number }): Promise<GithubMergeCandidate> {
      const gh = await connectedClient(connection, orgId, repo);
      const [pull, settings, tokenAccount] = await Promise.all([gh.get(repo, `/repos/${repo}/pulls/${number}`, pullSchema), gh.get(repo, `/repos/${repo}`, repoSchema), tokenAccountOf(gh, repo)]);
      return {
        number: pull.number,
        url: pull.html_url,
        title: pull.title,
        state: pull.merged_at ? 'merged' : pull.state,
        headSha: pull.head.sha,
        headRef: pull.head.ref,
        headRepo: pull.head.repo?.full_name ?? null,
        baseRef: pull.base.ref,
        mergeState: mergeStateOf(pull),
        methods: MERGE_METHODS.filter((m) => settings[SETTING_OF[m]] === true),
        tokenCanWrite: canWrite(settings),
        tokenAccount,
        reviews: await reviewsOf(gh, repo, pull),
        mergedAt: pull.merged_at ?? null,
        mergedBy: pull.merged_by?.login ?? null,
        mergeCommit: pull.merged_at ? (pull.merge_commit_sha ?? null) : null,
      };
    },

    async openOnBranch(orgId, { repo, branch }) {
      const gh = await connectedClient(connection, orgId, repo);
      const head = encodeURIComponent(`${repo.split('/')[0]}:${branch}`);
      const pulls = await gh.get(repo, `/repos/${repo}/pulls?state=open&head=${head}&per_page=${MAX_ON_BRANCH}`, onBranchSchema);
      return pulls.filter((p) => p.head.ref === branch && p.head.repo?.full_name.toLowerCase() === repo.toLowerCase()).map((p) => ({ number: p.number, url: p.html_url }));
    },

    async merge(orgId, { repo, number, headSha, method }): Promise<GithubMergeResult> {
      const gh = await connectedClient(connection, orgId, repo);
      try {
        const res = await gh.request(`/repos/${repo}/pulls/${number}/merge`, { method: 'PUT', body: JSON.stringify({ sha: headSha, merge_method: method }), redirect: 'manual' });
        if (res.status >= 500) return { status: 'unknown' };
        if (!res.ok) return await refusalOf(res);
        const merged = mergedSchema.safeParse(await res.json());
        return merged.success ? { status: 'merged', commit: merged.data.sha } : { status: 'unknown' };
      } catch {
        return { status: 'unknown' };
      }
    },
  };
}
