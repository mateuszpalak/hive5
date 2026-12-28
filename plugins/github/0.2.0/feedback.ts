import type { WebhookEvent } from '@hive/plugin-sdk';
import { GitHubError, type GitHubClient } from './client.ts';
import { isHiveAuthored } from './extensions.ts';
import { FollowUps } from './followups.ts';
import { client, projectForRepo, summarizePull, validRepo, type GitHubContext, type GitHubSettings, type JsonObject } from './pulls.ts';
import { isDenied, PermissionMissing, withPermission } from './requirements.ts';
import {
  checkSuiteHookSchema,
  ghCheckRunSchema,
  ghCommitSchema,
  ghCommitStatusSchema,
  ghPullSchema,
  ghUserSchema,
  pushHookSchema,
  reviewCommentHookSchema,
  reviewHookSchema,
  statusHookSchema,
  type GhPull,
} from './schemas.ts';

export interface PullFeedbackOptions {
  checkDelaysMs?: readonly number[];
  conflictDelaysMs?: readonly number[];
}

const CHECK_DELAYS_MS = [2_000, 5_000, 30_000];
const CONFLICT_DELAYS_MS = [5_000, 5_000, 20_000, 60_000];
export const MAX_PULLS_PER_PUSH = 30;
const MAX_PULLS_PER_COMMIT = 10;
const MAX_LISTED_CHECKS = 20;
const MAX_TEXT = 10_000;
const MAX_PULL_BODY = 2_000;
const ACCOUNT_CACHE_MS = 24 * 3600_000;
const PULL_ACTIONS_THAT_MOVE_A_BRANCH = new Set(['opened', 'reopened', 'synchronize', 'edited']);

interface FinishedCheck {
  name: string;
  conclusion: string;
  url: string | null;
}

type ChecksState = { state: 'pending' | 'none' } | { state: 'finished'; conclusion: 'success' | 'failure'; total: number; failed: FinishedCheck[] };

const short = (text: string | null | undefined, max = MAX_TEXT): string => (text && text.length > max ? `${text.slice(0, max)}…` : (text ?? ''));

function isFork(repo: string, pull: GhPull): boolean {
  return pull.head.repo?.full_name.toLowerCase() !== repo.toLowerCase();
}

interface FeedbackInput {
  repo: string;
  pull: GhPull;
  action: string;
  details: JsonObject;
  dedupe: string;
  cause: { kind: 'commit' | 'comment'; at: string | null; byAgentAccount: boolean };
  sender: string | null;
  url: string;
}

function feedbackPayload(settings: GitHubSettings, input: FeedbackInput): JsonObject {
  const { repo, pull } = input;
  const projectId = projectForRepo(settings, repo);
  const subject = `github:${repo.toLowerCase()}#${pull.number}`;
  return {
    action: input.action,
    repo,
    ...(projectId ? { projectId } : {}),
    ...input.details,
    pr: { ...summarizePull(pull), body: short(pull.body, MAX_PULL_BODY), fork: isFork(repo, pull) },
    repository: { full_name: repo },
    sender: input.sender,
    via: 'webhook',
    external: { kind: 'github', id: `${repo}#${pull.number}`, url: input.url },
    dedupeKey: `${subject}:${input.dedupe}`,
    deliverOnce: true,
    feedback: { subject, ...input.cause },
  };
}

function conclusionOf(all: FinishedCheck[]): ChecksState {
  const replaced = (check: FinishedCheck) => check.conclusion === 'cancelled' && all.some((other) => other.name === check.name && other.conclusion !== 'cancelled');
  const checks = all.filter((c) => !replaced(c));
  const failed = checks.filter((c) => !['success', 'neutral', 'skipped'].includes(c.conclusion));
  return { state: 'finished', conclusion: failed.length ? 'failure' : 'success', total: checks.length, failed };
}

async function readCheckRuns(ctx: GitHubContext, gh: GitHubClient, repo: string, sha: string) {
  return withPermission(ctx, 'checks', async () => {
    try {
      return await gh.pages(`/repos/${repo}/commits/${sha}/check-runs`, 'check_runs', ghCheckRunSchema);
    } catch (err) {
      if (!isDenied(err)) throw err;
      return gh.pages(`/repos/${repo}/actions/runs`, 'workflow_runs', ghCheckRunSchema, { head_sha: sha });
    }
  });
}

async function readChecks(ctx: GitHubContext, gh: GitHubClient, repo: string, sha: string): Promise<ChecksState> {
  const runs = await readCheckRuns(ctx, gh, repo, sha);
  const statuses = await withPermission(ctx, 'statuses', () => gh.pages(`/repos/${repo}/commits/${sha}/status`, 'statuses', ghCommitStatusSchema));
  if (runs.length + statuses.length === 0) return { state: 'none' };
  if (runs.some((r) => r.status !== 'completed') || statuses.some((s) => s.state === 'pending')) return { state: 'pending' };
  return conclusionOf([
    ...runs.map((r) => ({ name: r.name, conclusion: r.conclusion ?? 'failure', url: r.html_url ?? null })),
    ...statuses.map((s) => ({ name: s.context, conclusion: s.state, url: s.target_url ?? null })),
  ]);
}

async function committedAt(ctx: GitHubContext, gh: GitHubClient, repo: string, sha: string): Promise<string | null> {
  const commit = await withPermission(ctx, 'contents', () => gh.get(`/repos/${repo}/commits/${sha}`, ghCommitSchema));
  return commit.commit.committer?.date ?? null;
}

async function connectedAccount(ctx: GitHubContext): Promise<string | null> {
  const cached = await ctx.kv.get<{ login: string | null; at: number }>('account');
  if (cached && Date.now() - cached.at < ACCOUNT_CACHE_MS) return cached.login;
  let login: string | null = null;
  try {
    login = (await client(ctx).get('/user', ghUserSchema)).login;
  } catch (err) {
    if (!(err instanceof GitHubError)) throw err;
  }
  await ctx.kv.set('account', { login, at: Date.now() });
  return login;
}

async function mayBeAgent(ctx: GitHubContext, author: string | null, pull: GhPull): Promise<boolean> {
  if (!author || author === pull.user?.login) return true;
  return author === (await connectedAccount(ctx));
}

function givenUp(ctx: GitHubContext, err: unknown): 'done' {
  if (!(err instanceof PermissionMissing)) throw err;
  ctx.log.warn({ permission: err.permission }, 'a GitHub trigger cannot start: the token has no permission');
  return 'done';
}

async function emitFinishedChecks(ctx: GitHubContext, repo: string, sha: string, signal: AbortSignal): Promise<'done' | 'again'> {
  const gh = client(ctx, signal);
  const pulls = await withPermission(ctx, 'pulls', () => gh.list(`/repos/${repo}/commits/${sha}/pulls`, ghPullSchema));
  const current = pulls.filter((p) => p.state === 'open' && p.head.sha === sha).slice(0, MAX_PULLS_PER_COMMIT);
  if (current.length === 0) return 'done';
  const checks = await readChecks(ctx, gh, repo, sha);
  if (checks.state !== 'finished') return checks.state === 'none' ? 'done' : 'again';
  const at = await committedAt(ctx, gh, repo, sha);
  for (const pull of current) {
    await ctx.emit(
      'checks.finished',
      feedbackPayload(ctx.settings, {
        repo,
        pull,
        action: 'finished',
        details: {
          checks: {
            conclusion: checks.conclusion,
            total: checks.total,
            failedCount: checks.failed.length,
            failed: checks.failed.slice(0, MAX_LISTED_CHECKS).map((c) => ({ name: short(c.name, 200), conclusion: c.conclusion, url: c.url })),
            url: `${pull.html_url}/checks`,
          },
        },
        dedupe: `checks:${sha}:${checks.conclusion}`,
        cause: { kind: 'commit', at, byAgentAccount: false },
        sender: null,
        url: pull.html_url,
      }),
    );
  }
  return 'done';
}

async function emitConflicts(ctx: GitHubContext, repo: string, undecided: Set<number>, signal: AbortSignal): Promise<'done' | 'again'> {
  const gh = client(ctx, signal);
  for (const number of [...undecided]) {
    const pull = await withPermission(ctx, 'pulls', () => gh.get(`/repos/${repo}/pulls/${number}`, ghPullSchema));
    if (pull.state === 'open' && (pull.mergeable === null || pull.mergeable === undefined)) continue;
    if (pull.state === 'open' && pull.mergeable === false) {
      const at = await committedAt(ctx, gh, repo, pull.head.sha);
      await ctx.emit(
        'merge_conflict.found',
        feedbackPayload(ctx.settings, {
          repo,
          pull,
          action: 'found',
          details: { conflict: { base: pull.base.ref, baseSha: pull.base.sha ?? null } },
          dedupe: `conflict:${pull.head.sha}`,
          cause: { kind: 'commit', at, byAgentAccount: false },
          sender: null,
          url: pull.html_url,
        }),
      );
    }
    undecided.delete(number);
  }
  return undecided.size ? 'again' : 'done';
}

async function reviewEvents(ctx: GitHubContext, body: unknown): Promise<WebhookEvent[]> {
  const hook = reviewHookSchema.safeParse(body);
  if (!hook.success) return [];
  const { review, pull_request: pull, repository } = hook.data;
  if (pull.state !== 'open' || isHiveAuthored(review.body) || !validRepo(repository.full_name)) return [];
  const author = review.user?.login ?? null;
  const payload = feedbackPayload(ctx.settings, {
    repo: repository.full_name,
    pull,
    action: 'submitted',
    details: { review: { id: review.id, state: review.state.toLowerCase(), author, body: short(review.body), url: review.html_url, commitSha: review.commit_id ?? null } },
    dedupe: `review:${review.id}`,
    cause: { kind: 'comment', at: review.submitted_at ?? null, byAgentAccount: await mayBeAgent(ctx, author, pull) },
    sender: author,
    url: review.html_url,
  });
  return [{ event: 'review.submitted', payload }];
}

async function reviewCommentEvents(ctx: GitHubContext, body: unknown): Promise<WebhookEvent[]> {
  const hook = reviewCommentHookSchema.safeParse(body);
  if (!hook.success) return [];
  const { comment, pull_request: pull, repository } = hook.data;
  if (pull.state !== 'open' || isHiveAuthored(comment.body) || !validRepo(repository.full_name)) return [];
  const author = comment.user?.login ?? null;
  const reviewId = comment.pull_request_review_id ?? null;
  const payload = feedbackPayload(ctx.settings, {
    repo: repository.full_name,
    pull,
    action: 'created',
    details: {
      comment: { id: comment.id, reviewId, author, body: short(comment.body), url: comment.html_url, path: comment.path, line: comment.line ?? null, commitSha: comment.commit_id ?? null },
    },
    dedupe: reviewId === null ? `review-comment:${comment.id}` : `review-comments-of:${reviewId}`,
    cause: { kind: 'comment', at: comment.created_at ?? null, byAgentAccount: await mayBeAgent(ctx, author, pull) },
    sender: author,
    url: comment.html_url,
  });
  return [{ event: 'review_comment.created', payload }];
}

export function createPullFeedback(options: PullFeedbackOptions) {
  const followUps = new FollowUps();
  const checkDelaysMs = options.checkDelaysMs ?? CHECK_DELAYS_MS;
  const conflictDelaysMs = options.conflictDelaysMs ?? CONFLICT_DELAYS_MS;

  function checksMoved(ctx: GitHubContext, repo: string, sha: string): void {
    if (!validRepo(repo)) return;
    followUps.request({
      key: `${ctx.orgId}:checks:${repo}@${sha}`,
      log: ctx.log,
      delaysMs: checkDelaysMs,
      step: (signal) => emitFinishedChecks(ctx, repo, sha, signal).catch((err: unknown) => givenUp(ctx, err)),
    });
  }

  function pullChanged(ctx: GitHubContext, repo: string, action: string, number: number): void {
    if (!validRepo(repo) || !Number.isInteger(number) || !PULL_ACTIONS_THAT_MOVE_A_BRANCH.has(action)) return;
    const undecided = new Set([number]);
    followUps.request({
      key: `${ctx.orgId}:conflict:${repo}#${number}`,
      log: ctx.log,
      delaysMs: conflictDelaysMs,
      step: (signal) => emitConflicts(ctx, repo, undecided, signal).catch((err: unknown) => givenUp(ctx, err)),
    });
  }

  function basePushed(ctx: GitHubContext, repo: string, branch: string): void {
    if (!validRepo(repo)) return;
    let undecided: Set<number> | null = null;
    followUps.request({
      key: `${ctx.orgId}:conflicts:${repo}:${branch}`,
      log: ctx.log,
      delaysMs: conflictDelaysMs,
      step: async (signal) => {
        try {
          if (!undecided) {
            const query = { state: 'open', base: branch, sort: 'updated', direction: 'desc', per_page: MAX_PULLS_PER_PUSH };
            const pulls = await withPermission(ctx, 'pulls', () => client(ctx, signal).list(`/repos/${repo}/pulls`, ghPullSchema, query));
            undecided = new Set(pulls.map((p) => p.number));
          }
          return await emitConflicts(ctx, repo, undecided, signal);
        } catch (err) {
          return givenUp(ctx, err);
        }
      },
    });
  }

  async function handle(ctx: GitHubContext, event: string, body: unknown): Promise<WebhookEvent[]> {
    switch (event) {
      case 'check_suite': {
        const hook = checkSuiteHookSchema.safeParse(body);
        if (hook.success) checksMoved(ctx, hook.data.repository.full_name, hook.data.check_suite.head_sha);
        return [];
      }
      case 'status': {
        const hook = statusHookSchema.safeParse(body);
        if (hook.success) checksMoved(ctx, hook.data.repository.full_name, hook.data.sha);
        return [];
      }
      case 'push': {
        const hook = pushHookSchema.safeParse(body);
        if (hook.success && !hook.data.deleted) basePushed(ctx, hook.data.repository.full_name, hook.data.ref.slice('refs/heads/'.length));
        return [];
      }
      case 'pull_request_review':
        return reviewEvents(ctx, body);
      case 'pull_request_review_comment':
        return reviewCommentEvents(ctx, body);
      default:
        if (event !== 'ping') ctx.log.debug({ event }, 'ignored GitHub webhook event');
        return [];
    }
  }

  return { handle, pullChanged, idle: () => followUps.idle(), stop: () => followUps.stop() };
}
