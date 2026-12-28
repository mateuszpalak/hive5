import type { PrFixState } from '@hive/contracts';
import { notifyUsers, sm, type ModuleContext } from '../../../sdk.ts';
import type { FixReason } from './reasons.ts';
import type { FeedbackRow, FixRow, FixStore } from './store.ts';

const BATCH_MS = 15_000;
export const RETRY_MS = 60_000;
export const MAX_CHECKS_POLLS = 360;
const MAX_GITHUB_RETRIES = 30;

const WORKING_STATES = ['waiting', 'fixing', 'checking', 'green'] as const satisfies readonly PrFixState[];
const OPEN_STATES = [...WORKING_STATES, 'needs_person'] as const satisfies readonly PrFixState[];

export type Outcomes = ReturnType<typeof createOutcomes>;

export function createOutcomes(ctx: ModuleContext, store: FixStore) {
  async function changed(fix: FixRow): Promise<void> {
    await ctx.bus.emit('automation.pr_fix.changed', { orgId: fix.orgId, fixId: fix.id, projectId: fix.projectId, taskId: fix.taskId }, { audience: { org: fix.orgId } });
  }

  const unsettled = (rows: FeedbackRow[]) => rows.filter((r) => r.state === 'open' || r.state === 'working').map((r) => r.id);

  async function needsPerson(fix: FixRow, reason: FixReason): Promise<void> {
    if (!(await store.move(fix.id, WORKING_STATES, { state: 'needs_person', reason }))) return;
    await store.setFeedback(unsettled(await store.feedback([fix.id])), { state: 'needs_person', reason });
    await changed(fix);
    const attempts = await store.attempts([fix.id]);
    await notifyUsers(ctx, [fix.payerId], {
      kind: 'approval',
      title: sm('notify.prFixNeedsPerson', { repo: fix.repo, number: fix.prNumber }),
      body: sm('notify.prFixNeedsPersonBody', { used: attempts.length, max: fix.maxAttempts }),
      link: `/agents/runs/${attempts.at(-1)?.runId ?? fix.originRunId}`,
      onlyMembersOf: fix.orgId,
    });
  }

  async function end(fix: FixRow, to: { state: 'stopped' | 'closed'; reason: FixReason; feedback: 'needs_person' | 'dismissed'; said?: string | null }): Promise<boolean> {
    if (!(await store.move(fix.id, OPEN_STATES, { state: to.state, reason: to.reason }))) return false;
    const attempt = await store.runningAttempt(fix.id);
    if (attempt) await store.finishAttempt(attempt, { state: 'failed' });
    const rows = await store.feedback([fix.id]);
    const left = to.feedback === 'dismissed' ? rows.filter((r) => r.state !== 'fixed' && r.state !== 'dismissed').map((r) => r.id) : unsettled(rows);
    await store.setFeedback(left, { state: to.feedback, reason: to.said || to.reason });
    await changed(fix);
    if (attempt?.runId) {
      await ctx.services
        .get('agents')
        .cancelRun(attempt.runId, 'The automatic fixes for this pull request were stopped')
        .catch((err: unknown) => ctx.log.warn({ err, runId: attempt.runId }, 'stopping a pull request fix run failed'));
    }
    return true;
  }

  const stop = (fix: FixRow, reason: FixReason) => end(fix, { state: 'stopped', reason, feedback: 'needs_person' });
  const pullClosed = (fix: FixRow) => end(fix, { state: 'closed', reason: 'pull_closed', feedback: 'dismissed' });

  async function tryAgainLater(fix: FixRow, err: unknown): Promise<void> {
    ctx.log.warn({ err, fixId: fix.id }, 'pull request fix: GitHub could not be read');
    if ((await store.wakeIn(fix.id, RETRY_MS, { counts: true })) > (fix.state === 'checking' ? MAX_CHECKS_POLLS : MAX_GITHUB_RETRIES)) await needsPerson(fix, 'github_unavailable');
  }

  async function wait(fix: FixRow): Promise<void> {
    if (await store.move(fix.id, [fix.state], { state: 'waiting', wakeInMs: BATCH_MS })) await changed(fix);
  }

  async function afterFeedback(fix: FixRow): Promise<void> {
    const open = (await store.feedback([fix.id])).some((r) => r.state === 'open');
    if (open) return wait(fix);
    if (await store.move(fix.id, [fix.state], { state: 'checking', wakeInMs: RETRY_MS })) await changed(fix);
  }

  async function checksPassed(fix: FixRow): Promise<void> {
    const rows = await store.feedback([fix.id]);
    await store.setFeedback(
      rows.filter((r) => r.kind === 'checks' && (r.state === 'open' || r.state === 'working')).map((r) => r.id),
      { state: 'fixed' },
    );
    if (!rows.some((r) => r.kind !== 'checks' && r.state === 'open')) await store.move(fix.id, ['waiting', 'checking'], { state: 'green' });
    await changed(fix);
  }

  return { changed, needsPerson, end, stop, pullClosed, tryAgainLater, wait, afterFeedback, checksPassed };
}
