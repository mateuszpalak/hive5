import { isRunActive, makeProvenance, uuidOrNull, type AgentRun } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import { hasActiveWork } from '../loop-guard.ts';
import type { Inputs, Prepared } from './inputs.ts';
import { withinPayerShare } from './limit-share.ts';
import { RETRY_MS, type Outcomes } from './outcomes.ts';
import { feedbackAnswers, fixPrompt } from './prompt.ts';
import type { FixReason } from './reasons.ts';
import type { AttemptRow, FixRow, FixStore } from './store.ts';

const PUSH_LAG_MS = 20_000;
const MAX_PUSH_LAG_LOOKS = 3;

export function createAttempts(ctx: ModuleContext, store: FixStore, outcomes: Outcomes, { reads, usablePull, prepare }: Inputs) {
  const { afterFeedback, changed, needsPerson, stop } = outcomes;

  async function launch(fix: FixRow, attempt: AttemptRow, { feedback }: Prepared): Promise<void> {
    const agents = ctx.services.get('agents');
    try {
      const origin = await agents.getRun(fix.originRunId);
      const repoId = uuidOrNull(origin?.context.repoId);
      const chosenDevice = origin?.context['runnerTarget'];
      const run = await agents.runAgent(fix.agentId, {
        prompt: fixPrompt({ ...fix, number: fix.prNumber, base: fix.baseBranch, head: attempt.headBefore, attempt: attempt.number, feedback }),
        actingUserId: fix.payerId,
        idempotencyKey: `pr-fix:${attempt.id}`,
        ...(typeof chosenDevice === 'string' ? { runnerTarget: chosenDevice } : {}),
        context: {
          prFixId: fix.id,
          projectId: fix.projectId,
          ...(repoId ? { repoId } : {}),
          ...(fix.taskId ? { taskId: fix.taskId } : {}),
          runTitle: `Fix ${fix.repo}#${fix.prNumber} (${attempt.number}/${fix.maxAttempts})`,
          provenance: makeProvenance('webhook', { sourceId: `pr-fix:${fix.id}` }),
        },
      });
      const ids = feedback.map((f) => f.id);
      await store.setAttemptRun(attempt.id, run.runId, ids);
      await store.setFeedback(ids, { state: 'working' });
      await ctx.audit({
        orgId: fix.orgId,
        actor: { kind: 'system' },
        action: 'automations.pr_fix.attempt',
        target: fix.id,
        data: { runId: run.runId, attempt: attempt.number, repo: fix.repo, number: fix.prNumber },
      });
      await changed(fix);
    } catch (err) {
      ctx.log.warn({ err, fixId: fix.id }, 'pull request fix: the run did not start');
      await store.finishAttempt(attempt, { state: 'failed' });
      await needsPerson(fix, 'start_failed');
    }
  }

  async function start(fix: FixRow): Promise<void> {
    const consent = await store.switchOf(fix.projectId, fix.payerId);
    if (!consent || !(await ctx.auth.getOrgRole(fix.payerId, fix.orgId))) return void (await stop(fix, 'switched_off'));
    if (await hasActiveWork(ctx, fix.orgId, fix.subject)) return void (await store.wakeIn(fix.id, RETRY_MS, { counts: false }));
    const prepared = await prepare(fix, 'open');
    if (!prepared) return;
    if (!prepared.feedback.length) return afterFeedback(fix);
    if (fix.attemptsUsed >= fix.maxAttempts) return needsPerson(fix, 'limit');
    if (!(await withinPayerShare(ctx, store, fix))) return needsPerson(fix, 'limit_share');
    const attempt = await store.claimAttempt(fix.id, fix.knownHead, RETRY_MS);
    if (attempt) await launch(fix, attempt, prepared);
  }

  return { start, settle: createSettlement(ctx, store, outcomes, { reads, usablePull, prepare }, launch) };
}

type Launch = (fix: FixRow, attempt: AttemptRow, prepared: Prepared) => Promise<void>;

function createSettlement(
  ctx: ModuleContext,
  store: FixStore,
  { afterFeedback, needsPerson, tryAgainLater }: Outcomes,
  { reads, usablePull, prepare }: Pick<Inputs, 'reads' | 'usablePull' | 'prepare'>,
  launch: Launch,
) {
  async function applyAnswers(fix: FixRow, attempt: AttemptRow, run: AgentRun, pushed: boolean): Promise<FixReason | null> {
    const answers = feedbackAnswers(run.status === 'succeeded' ? run.result : null);
    const rows = new Map((await store.feedback([fix.id])).map((r) => [r.id, r]));
    let left: FixReason | null = null;
    for (const [i, id] of attempt.feedbackIds.entries()) {
      const row = rows.get(id);
      if (row?.state !== 'working') continue;
      const answer = answers.get(i);
      if (answer && answer.outcome !== 'fixed') {
        await store.setFeedback([row.id], { state: answer.outcome, reason: answer.reason, saidByAgent: true });
        left = answer.outcome === 'needs_person' ? 'agent_asked' : (left ?? 'dismissed');
      } else if (pushed && row.kind !== 'checks') await store.setFeedback([row.id], { state: 'fixed' });
    }
    return left;
  }

  async function settleUnpushed(fix: FixRow, attempt: AttemptRow, run: AgentRun): Promise<void> {
    const commits = await ctx.services.get('agents').runCommits(run.id);
    const committed = commits.end !== null && commits.end !== commits.start && commits.end !== attempt.headBefore;
    if (committed && fix.deferrals < MAX_PUSH_LAG_LOOKS) return void (await store.wakeIn(fix.id, PUSH_LAG_MS, { counts: true }));
    await store.finishAttempt(attempt, { state: run.status === 'succeeded' ? 'not_pushed' : 'failed' });
    const left = await applyAnswers(fix, attempt, run, false);
    await needsPerson(fix, left ?? (run.status === 'succeeded' ? 'nothing_pushed' : 'run_failed'));
  }

  async function settlePushed(fix: FixRow, attempt: AttemptRow, run: AgentRun, head: string): Promise<void> {
    const commits = await ctx.services.get('agents').runCommits(run.id);
    const onlyTheRunPushed = commits.start !== null && commits.start !== commits.end && commits.end === head && attempt.otherHeads.every((h) => h === head);
    const problem: FixReason | null = !onlyTheRunPushed ? 'unverified_push' : (await reads().isAhead(fix.orgId, { repo: fix.repo, from: attempt.headBefore, to: head })) ? null : 'history_rewritten';
    if (problem) {
      await store.finishAttempt(attempt, { state: 'failed', headAfter: head });
      return needsPerson(fix, problem);
    }
    if (!(await store.finishAttempt(attempt, { state: 'pushed', headAfter: head }))) return;
    const left = await applyAnswers(fix, attempt, run, true);
    return left ? needsPerson(fix, left) : afterFeedback(fix);
  }

  async function settle(fix: FixRow): Promise<void> {
    const attempt = await store.runningAttempt(fix.id);
    if (!attempt) return needsPerson(fix, 'run_failed');
    if (!attempt.runId) {
      const prepared = await prepare(fix, 'open_or_working');
      return prepared ? launch(fix, attempt, prepared) : undefined;
    }
    const run = await ctx.services.get('agents').getRun(attempt.runId);
    if (run && isRunActive(run.status)) return void (await store.wakeIn(fix.id, RETRY_MS, { counts: false }));
    if (!run) {
      await store.finishAttempt(attempt, { state: 'failed' });
      return needsPerson(fix, 'run_failed');
    }
    try {
      const pull = await usablePull(fix);
      if (!pull) return;
      return pull.headSha === attempt.headBefore ? await settleUnpushed(fix, attempt, run) : await settlePushed(fix, attempt, run, pull.headSha);
    } catch (err) {
      return tryAgainLater(fix, err);
    }
  }

  return settle;
}
