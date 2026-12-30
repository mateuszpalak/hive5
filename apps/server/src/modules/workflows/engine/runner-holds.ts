import type { Id, JsonObject, RunnerHold } from '@hive/contracts';
import { expiredRunnerHold, parsePayerBlock } from '@hive/contracts';
import { decodeRunnerHold, encodeRunnerHold, notifyRunnerBlocked } from '../executors.ts';
import * as store from '../store.ts';
import type { StepRow, WorkflowRunView } from '../types.ts';
import { advanceLocked } from './advance.ts';
import { clock, TERMINAL, type EngineCore } from './core.ts';

const RETRIED_BY_PERSON = { reason: 'Tried again', log: 'Tried again by a person', carry: {} };

export async function foldIntoWaitingRun(core: EngineCore, workflowId: Id, sourceId: string | null): Promise<WorkflowRunView | null> {
  const res = await core.ctx.db.begin(async (tx) => {
    const waiting = await store.scheduleRunWaitingForRunner(tx, workflowId, sourceId);
    if (!waiting) return null;
    const run = await store.getRunRow(tx, waiting.runId, { forUpdate: true });
    const hold = decodeRunnerHold(waiting.meta['runnerHold']);
    if (!run || TERMINAL.has(run.status) || !hold || hold.state !== 'waiting') return null;
    const next: RunnerHold = { ...hold, coalesced: (hold.coalesced ?? 0) + 1 };
    const info = { runnerHold: encodeRunnerHold(next) };
    const step = await store.updateStep(tx, waiting.stepId, {
      meta: info,
      output: { ...((await store.getStep(tx, waiting.stepId))?.output ?? {}), ...info },
      appendLog: `[${clock()}] Another scheduled occurrence came while this run waits for a device: it runs once, here\n`,
    });
    return { run, step };
  });
  if (!res) return null;
  await core.emit(res.run, { steps: [res.step], run: false });
  return (await core.view(res.run.id))!;
}

export async function resumeRunnerHolds(core: EngineCore, device: { id: Id; ownerId: Id; orgId: Id }): Promise<number> {
  const held = await store.runnerHeldSteps(core.ctx.db, { orgId: device.orgId, payerId: device.ownerId });
  let resumed = 0;
  for (const h of held) {
    const hold = decodeRunnerHold(h.hold);
    if (!hold || hold.state !== 'waiting' || (!hold.anyDevice && hold.deviceId !== device.id)) continue;
    const ok = await restartHeldStep(core, h.runId, h.nodeId, {
      reason: 'A device of the author came online',
      log: 'The device is online: the step starts again',
      carry: { runnerDeadline: hold.deadline, ...(hold.coalesced ? { runnerCoalesced: hold.coalesced } : {}) },
      restartable: (step) => decodeRunnerHold(step.meta['runnerHold'])?.state === 'waiting',
    });
    if (ok) resumed++;
  }
  return resumed;
}

export async function expireRunnerHolds(core: EngineCore, at: Date = new Date()): Promise<number> {
  let expired = 0;
  for (const h of await store.runnerHeldSteps(core.ctx.db)) {
    const blocked = expiredRunnerHold(decodeRunnerHold(h.hold), at);
    if (!blocked) continue;
    const res = await core.locks.run(h.runId, () =>
      core.ctx.db.begin(async (tx) => {
        const run = await store.getRunRow(tx, h.runId, { forUpdate: true });
        const step = await store.getStep(tx, h.stepId);
        if (!run || TERMINAL.has(run.status) || !step || step.status !== 'blocked' || !expiredRunnerHold(decodeRunnerHold(step.meta['runnerHold']), at)) return null;
        const info = { runnerHold: encodeRunnerHold(blocked) };
        const updated = await store.updateStep(tx, step.id, {
          meta: info,
          output: { ...(step.output ?? {}), ...info },
          appendLog: `[${clock()}] No device of the author came online within 24 hours: the step is blocked; hand it off or try again\n`,
        });
        return { run, step: updated };
      }),
    );
    if (!res) continue;
    expired++;
    await core.emit(res.run, { steps: [res.step], run: false });
    if (res.run.actingUserId) {
      const def = await store.getDefinition(core.ctx.db, res.run.workflowId);
      const node = def?.graph.nodes.find((n) => n.id === h.nodeId);
      await notifyRunnerBlocked(core.ctx, { runId: res.run.id, payerId: res.run.actingUserId, title: `${def?.name ?? 'Workflow'}: ${node?.label || h.nodeId}`, hold: blocked });
    }
  }
  return expired;
}

export async function retryRunnerHold(core: EngineCore, input: { runId: Id; nodeId: string; actingUserId: Id }): Promise<boolean> {
  const ok = await restartHeldStep(core, input.runId, input.nodeId, { ...RETRIED_BY_PERSON, restartable: (step) => decodeRunnerHold(step.meta['runnerHold']) !== null });
  if (ok) await auditStepRetry(core, 'workflow.step.runner_retried', input);
  return ok;
}

export async function retryPayerBlockedStep(core: EngineCore, input: { runId: Id; nodeId: string; actingUserId: Id }): Promise<boolean> {
  const ok = await restartHeldStep(core, input.runId, input.nodeId, { ...RETRIED_BY_PERSON, restartable: (step) => parsePayerBlock(step.meta)?.payerId === input.actingUserId });
  if (ok) await auditStepRetry(core, 'workflow.step.payer_retried', input);
  return ok;
}

async function auditStepRetry(core: EngineCore, action: string, input: { runId: Id; nodeId: string; actingUserId: Id }): Promise<void> {
  const run = await store.getRunRow(core.ctx.db, input.runId);
  if (run) await core.ctx.audit({ orgId: run.orgId, actor: { kind: 'user', id: input.actingUserId }, action, target: run.id, data: { nodeId: input.nodeId } });
}

export function startRunnerHoldSweep(core: EngineCore, intervalMs: number): void {
  if (core.holdTimer || intervalMs <= 0) return;
  core.holdTimer = setInterval(() => void core.track(expireRunnerHolds(core)).catch(() => {}), intervalMs);
  core.holdTimer.unref?.();
}

async function restartHeldStep(core: EngineCore, runId: Id, nodeId: string, opts: { reason: string; log: string; carry: JsonObject; restartable: (step: StepRow) => boolean }): Promise<boolean> {
  return core.track(
    core.locks.run(runId, async () => {
      const res = await core.ctx.db.begin(async (tx) => {
        const run = await store.getRunRow(tx, runId, { forUpdate: true });
        if (!run || TERMINAL.has(run.status)) return null;
        const step = (await store.latestSteps(tx, run.id)).find((st) => st.nodeId === nodeId);
        if (!step || step.status !== 'blocked' || !opts.restartable(step)) return null;
        const closed = await store.updateStep(tx, step.id, { status: 'failed', error: opts.reason, appendLog: `[${clock()}] ${opts.log}\n`, finished: true });
        const [inserted] = await store.insertSteps(tx, run.id, [{ nodeId: step.nodeId, nodeKind: step.nodeKind, attempt: step.attempt + 1, log: `[${clock()}] ${opts.log}\n` }]);
        const meta: JsonObject = { ...opts.carry, ...(step.meta['reviewCarry'] ? { reviewCarry: step.meta['reviewCarry'] } : {}) };
        const fresh = Object.keys(meta).length ? await store.updateStep(tx, inserted!.id, { meta }) : inserted!;
        const updated = await store.updateRun(tx, run.id, { status: 'running' });
        return { run: updated, changed: [closed, fresh] };
      });
      if (!res) return false;
      await core.emit(res.run, { steps: res.changed, run: true });
      await advanceLocked(core, res.run.id);
      return true;
    }),
  );
}

export async function resumePayerBlockedStep(core: EngineCore, input: { runId: Id; nodeId: string; actingUserId: Id }): Promise<boolean> {
  return core.track(
    core.locks.run(input.runId, async () => {
      const res = await core.ctx.db.begin(async (tx) => {
        const run = await store.getRunRow(tx, input.runId, { forUpdate: true });
        if (!run || TERMINAL.has(run.status)) return null;
        const step = (await store.latestSteps(tx, run.id)).find((st) => st.nodeId === input.nodeId);
        if (!step || step.status !== 'blocked' || (!step.meta?.['payerBlocked'] && !step.meta?.['runnerHold'])) return null;
        const closed = await store.updateStep(tx, step.id, {
          status: 'failed',
          error: 'Handed off to another person',
          appendLog: `[${clock()}] Handed off; the step starts on the executor account\n`,
          finished: true,
        });
        const [inserted] = await store.insertSteps(tx, run.id, [{ nodeId: step.nodeId, nodeKind: step.nodeKind, attempt: step.attempt + 1, log: `[${clock()}] Retry after the handoff\n` }]);
        const fresh = step.meta['reviewCarry'] ? await store.updateStep(tx, inserted!.id, { meta: { reviewCarry: step.meta['reviewCarry'] } }) : inserted!;
        const updated = await store.updateRun(tx, run.id, { status: 'running' });
        return { run: updated, changed: [closed, fresh] };
      });
      if (!res) return false;
      await core.emit(res.run, { steps: res.changed, run: true });
      await advanceLocked(core, res.run.id);
      return true;
    }),
  );
}
