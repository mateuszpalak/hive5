import { workflowStepIdempotencyKey, errorMessage } from '@hive/contracts';
import { actionParams, checkActionEffect } from '../executors.ts';
import { flowIdOf } from '../revision.ts';
import * as store from '../store.ts';
import { storedJsonObject } from '../stored-json.ts';
import type { RunRow, StepOutcome, StepRow } from '../types.ts';
import { advanceLocked } from './advance.ts';
import { completeLocked } from './complete.ts';
import { clock, type EngineCore } from './core.ts';
import { onFlowBudgetDecided } from './lifecycle.ts';
import { onTaskChanged } from './manual.ts';

const LIVE_AGENT_RUN = new Set<string>(['pending', 'running', 'blocked', 'waiting_for_runner', 'queued']);

async function recoveryPlan(core: EngineCore, run: RunRow, st: StepRow): Promise<{ kind: 'complete'; outcome: StepOutcome } | { kind: 'requeue'; inheritKey: boolean; log: string }> {
  if (st.nodeKind === 'agent' && typeof st.meta['agentRunId'] === 'string') {
    const agentRun = await core.ctx.services
      .optional('agents')
      ?.getRun(st.meta['agentRunId'])
      .catch(() => null);
    if (agentRun?.status === 'succeeded') {
      return {
        kind: 'complete',
        outcome: { status: 'succeeded', output: { result: agentRun.result ?? '', agentRunId: agentRun.id, agentId: agentRun.agentId }, log: 'Agent result recovered after a restart' },
      };
    }
    if (agentRun && LIVE_AGENT_RUN.has(String(agentRun.status))) return { kind: 'requeue', inheritKey: true, log: 'Resumed after a server restart; joining the running agent run' };
    return { kind: 'requeue', inheritKey: false, log: 'Resumed after a server restart' };
  }
  const revisionChoice = st.nodeKind === 'decision' && st.meta['revisionChoice'] ? storedJsonObject(st.meta['revisionChoice'], core.ctx.log, 'workflow_steps.meta.revisionChoice', st.id) : null;
  if (revisionChoice) return { kind: 'complete', outcome: { status: 'succeeded', output: revisionChoice, log: 'The changed choice applied after a restart' } };
  if (st.nodeKind === 'decision' && typeof st.meta['agentRunId'] === 'string') {
    return { kind: 'requeue', inheritKey: true, log: 'Resumed after a server restart; joining the agent run that recommends' };
  }
  if (st.nodeKind === 'approval' && typeof st.meta['approvalId'] === 'string') {
    return { kind: 'complete', outcome: { status: 'blocked', log: 'Gate resumed after a restart' } };
  }
  if (st.nodeKind === 'action' && typeof st.meta['actionStartedAt'] === 'string') {
    const key = st.idempotencyKey ?? workflowStepIdempotencyKey(run.id, st.nodeId, st.attempt);
    const action = typeof st.input['action'] === 'string' ? st.input['action'] : '';
    const check = await checkActionEffect(core.ctx, run, action, actionParams(st.input), key);
    if (check.status === 'found') {
      return {
        kind: 'complete',
        outcome: { status: 'succeeded', output: { ...check.output, idempotent: true, recovered: true }, log: `Action ${action} was done before the restart (key ${key})` },
      };
    }
    if (check.status === 'not_found') return { kind: 'requeue', inheritKey: true, log: `Resumed after a server restart; action ${action} was not done` };
    return {
      kind: 'complete',
      outcome: {
        status: 'needs_review',
        reason: `The server was restarted during the action ${action}. ${check.reason}. Check whether the effect (e.g. a comment, a deployment) exists, and choose "Retry" or "Mark as done".`,
      },
    };
  }
  return { kind: 'requeue', inheritKey: st.nodeKind === 'human_task', log: 'Resumed after a server restart' };
}

export async function recover(core: EngineCore): Promise<number> {
  const ids = await store.activeRunIds(core.ctx.db);
  for (const runId of ids) {
    await core.track(
      core.locks.run(runId, async () => {
        const latest = await store.latestSteps(core.ctx.db, runId);
        const run = await store.getRunRow(core.ctx.db, runId);
        if (!run) return;
        const requeue: { step: StepRow; inheritKey: boolean; log: string }[] = [];
        const completions: { step: StepRow; outcome: StepOutcome }[] = [];
        for (const st of latest) {
          if (st.status !== 'running' || core.active.has(st.id)) continue;
          let decision;
          try {
            decision = await recoveryPlan(core, run, st);
          } catch (err) {
            decision = { kind: 'complete' as const, outcome: { status: 'needs_review' as const, reason: `Could not resume the step after a restart: ${errorMessage(err)}` } };
          }
          if (decision.kind === 'complete') completions.push({ step: st, outcome: decision.outcome });
          else requeue.push({ step: st, inheritKey: decision.inheritKey, log: decision.log });
        }
        for (const c of completions) await completeLocked(core, c.step.id, c.outcome);
        if (requeue.length) {
          const changed = await core.ctx.db.begin(async (tx) => {
            const out: StepRow[] = [];
            for (const { step } of requeue) {
              out.push(await store.updateStep(tx, step.id, { status: 'failed', error: 'Stopped by a server restart', finished: true }));
            }
            await store.cancelPendingApprovals(
              tx,
              runId,
              requeue.map((r) => r.step.id),
            );
            out.push(
              ...(await store.insertSteps(
                tx,
                runId,
                requeue.map(({ step, inheritKey, log }) => ({
                  nodeId: step.nodeId,
                  nodeKind: step.nodeKind,
                  attempt: step.attempt + 1,
                  log: `[${clock()}] ${log}\n`,
                  idempotencyKey: inheritKey ? (step.idempotencyKey ?? workflowStepIdempotencyKey(runId, step.nodeId, step.attempt)) : null,
                })),
              )),
            );
            return out;
          });
          await core.emit(run, { steps: changed, run: false });
        }
        await advanceLocked(core, runId);
      }),
    );
    const parked = (await store.latestSteps(core.ctx.db, runId)).some((s) => s.status === 'blocked' && s.meta['flowBudgetParked'] === true);
    if (parked) {
      const flow = await core.ctx.services
        .optional('agents')
        ?.getFlowBudget(flowIdOf((await store.getRunRow(core.ctx.db, runId)) ?? { id: runId, flowId: null }))
        .catch(() => null);
      if (flow?.status === 'active') await onFlowBudgetDecided(core, { workflowRunId: runId, action: 'continue', decidedBy: null });
      else if (flow?.status === 'ended') await onFlowBudgetDecided(core, { workflowRunId: runId, action: 'end', decidedBy: null });
    }
    const blocked = (await store.latestSteps(core.ctx.db, runId)).filter((s) => s.status === 'blocked' && s.nodeKind === 'human_task' && typeof s.meta['taskId'] === 'string');
    for (const st of blocked) {
      const task = await core.ctx.services
        .optional('tasks')
        ?.getTask(st.meta['taskId'] as string)
        .catch(() => null);
      if (task) await onTaskChanged(core, task);
    }
  }
  return ids.length;
}
