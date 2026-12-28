import type { GithubPull, GithubPullReads, Id } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import type { Outcomes } from './outcomes.ts';
import type { FeedbackInput } from './prompt.ts';
import type { FixReason } from './reasons.ts';
import type { FeedbackRow, FixRow, FixStore } from './store.ts';

export interface Prepared {
  feedback: FeedbackInput[];
}

export type Inputs = ReturnType<typeof createInputs>;

export function createInputs(ctx: ModuleContext, store: FixStore, { pullClosed, stop, tryAgainLater }: Outcomes) {
  function reads(): GithubPullReads {
    return ctx.services.get('github').pulls;
  }

  async function mayAskForChanges(orgId: Id, repo: string, author: string | null): Promise<boolean> {
    return author !== null && (await reads().canWrite(orgId, { repo, login: author }));
  }

  async function usablePull(fix: FixRow): Promise<GithubPull | null> {
    const pull = await reads().pull(fix.orgId, { repo: fix.repo, number: fix.prNumber });
    if (!pull.open) {
      await pullClosed(fix);
      return null;
    }
    const own = pull.headRepo?.toLowerCase() === fix.repo.toLowerCase() && pull.headRef === fix.branch && pull.headRef !== pull.baseRef && pull.headRef !== pull.defaultBranch;
    if (own) return pull;
    await stop(fix, 'not_agent_branch');
    return null;
  }

  async function inputOf(fix: FixRow, row: FeedbackRow, pull: GithubPull): Promise<FeedbackInput | { drop: 'fixed' | FixReason }> {
    if (row.kind === 'conflict') return pull.conflicts === false ? { drop: 'fixed' } : { id: row.id, kind: 'conflict', base: pull.baseRef };
    if (row.kind === 'checks') {
      const checks = await reads().failedChecks(fix.orgId, { repo: fix.repo, sha: fix.knownHead });
      return checks.length ? { id: row.id, kind: 'checks', checks } : { drop: 'fixed' };
    }
    const review = await reads().review(fix.orgId, { repo: fix.repo, number: fix.prNumber, reviewId: row.reviewId! });
    if (review.state !== 'changes_requested') return { drop: 'withdrawn' };
    return (await mayAskForChanges(fix.orgId, fix.repo, review.author)) ? { id: row.id, kind: 'review', review } : { drop: 'no_write_access' };
  }

  async function prepare(fix: FixRow, state: 'open' | 'open_or_working'): Promise<Prepared | null> {
    try {
      const pull = await usablePull(fix);
      if (!pull) return null;
      if (pull.headSha !== fix.knownHead) {
        if (fix.heads.includes(pull.headSha)) throw new Error('GitHub still shows an older commit');
        await stop(fix, 'other_push');
        return null;
      }
      const rows = (await store.feedback([fix.id])).filter((r) => r.state === 'open' || (state === 'open_or_working' && r.state === 'working'));
      const feedback: FeedbackInput[] = [];
      for (const row of rows) {
        const input = await inputOf(fix, row, pull);
        if (!('drop' in input)) feedback.push(input);
        else await store.setFeedback([row.id], input.drop === 'fixed' ? { state: 'fixed' } : { state: 'dismissed', reason: input.drop });
      }
      return { feedback };
    } catch (err) {
      await tryAgainLater(fix, err);
      return null;
    }
  }

  return { reads, mayAskForChanges, usablePull, prepare };
}
