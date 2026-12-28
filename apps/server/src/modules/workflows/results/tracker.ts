import type { GithubPullRequest, Id, IntegrationEventPayload, IsoDate } from '@hive/contracts';
import { z } from 'zod';
import type { ModuleContext } from '../../../sdk.ts';
import {
  claimDueChecks,
  findPullRequest,
  linkRelatedRuns,
  linkRuns,
  linkTriggeredRuns,
  markChecked,
  reopenPullRequest,
  settlePullRequest,
  upsertPullRequest,
  type PullRequestRow,
} from './recording.ts';

const CHECK_BATCH = 20;
export const SHARED_BRANCHES: ReadonlySet<string> = new Set(['main', 'master']);

const pullRequestEventSchema = z.object({
  repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/),
  pull_request: z.object({
    number: z.int32().positive(),
    html_url: z.string().nullish(),
    merged: z.boolean().nullish(),
    head: z.object({ ref: z.string().min(1) }),
  }),
  pr: z.object({ updatedAt: z.iso.datetime({ offset: true }).nullish() }).nullish(),
});

function endOf(pull: GithubPullRequest): { state: 'merged' | 'closed'; at: IsoDate } | null {
  if (pull.mergedAt) return { state: 'merged', at: pull.mergedAt };
  return pull.closedAt ? { state: 'closed', at: pull.closedAt } : null;
}

export class PullRequestTracker {
  readonly #ctx: ModuleContext;
  #timer: ReturnType<typeof setInterval> | null = null;
  #sweeping: Promise<void> | null = null;

  readonly #onChanged: (pullRequestId: Id) => void;

  constructor(ctx: ModuleContext, onChanged: (pullRequestId: Id) => void = () => {}) {
    this.#ctx = ctx;
    this.#onChanged = onChanged;
  }

  start(intervalMs: number): void {
    if (this.#timer || intervalMs <= 0) return;
    this.#timer = setInterval(() => void this.sweep(), intervalMs);
    this.#timer.unref?.();
  }

  async close(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    await this.#sweeping;
  }

  sweep(): Promise<void> {
    this.#sweeping ??= this.#checkDue()
      .catch((err: unknown) => this.#ctx.log.warn({ err }, 'checking pull requests failed'))
      .finally(() => {
        this.#sweeping = null;
      });
    return this.#sweeping;
  }

  async #checkDue(): Promise<void> {
    for (const pr of await claimDueChecks(this.#ctx.db, CHECK_BATCH)) await this.check(pr);
  }

  async onIntegrationEvent(event: IntegrationEventPayload): Promise<void> {
    if (event.app !== 'github' || !event.event.startsWith('pull_request.')) return;
    const parsed = pullRequestEventSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const { repo, pull_request: pull, pr: details } = parsed.data;
    const key = { orgId: event.orgId, repo, number: pull.number };
    const known = await findPullRequest(this.#ctx.db, key);
    const branchRuns = await this.#runsOnBranch(event.orgId, repo, pull.head.ref);
    if (!known && !branchRuns.length) return;
    const current = await this.#read(key);
    if (!known && current?.fromFork) return;
    const pr = known ?? (await upsertPullRequest(this.#ctx.db, { ...key, url: pull.html_url ?? null }));
    if (event.event === 'pull_request.reopened') {
      await reopenPullRequest(this.#ctx.db, pr.id);
      this.#onChanged(pr.id);
    }
    await linkTriggeredRuns(this.#ctx.db, pr.id);
    if (!current?.fromFork) await linkRuns(this.#ctx.db, pr.id, branchRuns, 'branch');
    if (current) return this.#apply(pr, current);
    if (event.event === 'pull_request.closed') {
      await this.#settle(pr, { state: pull.merged ? 'merged' : 'closed', at: details?.updatedAt ?? new Date().toISOString() });
    } else await linkRelatedRuns(this.#ctx.db, pr.id);
  }

  async #runsOnBranch(orgId: string, githubRepo: string, branch: string): Promise<string[]> {
    if (SHARED_BRANCHES.has(branch)) return [];
    const agents = this.#ctx.services.optional('agents');
    return agents ? agents.usage.workflowRunsOnBranch({ orgId, githubRepo, branch }) : [];
  }

  async #read(pr: Pick<PullRequestRow, 'orgId' | 'repo' | 'number'>): Promise<GithubPullRequest | null> {
    try {
      return (await this.#ctx.services.optional('github')?.pullRequest(pr.orgId, { repo: pr.repo, number: pr.number })) ?? null;
    } catch (err) {
      this.#ctx.log.warn({ err, repo: pr.repo, number: pr.number }, 'reading a pull request from GitHub failed');
      return null;
    }
  }

  async check(pr: PullRequestRow): Promise<void> {
    const current = await this.#read(pr);
    if (current) await this.#apply(pr, current);
    else await markChecked(this.#ctx.db, pr.id, true);
  }

  async #apply(pr: PullRequestRow, current: GithubPullRequest): Promise<void> {
    const end = endOf(current);
    if (end) return this.#settle(pr, end);
    await linkRelatedRuns(this.#ctx.db, pr.id);
    await markChecked(this.#ctx.db, pr.id, false);
  }

  async #settle(pr: PullRequestRow, end: { state: 'merged' | 'closed'; at: IsoDate }): Promise<void> {
    await this.#ctx.db.begin(async (tx) => {
      await settlePullRequest(tx, pr.id, end);
      await linkRelatedRuns(tx, pr.id);
    });
    this.#onChanged(pr.id);
  }
}
