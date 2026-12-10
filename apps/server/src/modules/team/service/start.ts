import { parseRunnerTarget, storedRunProvenanceSchema, UNTRUSTED_RUN_PROVENANCE, type AgentRunContext, type Handoff, type Id } from '@hive/contracts';
import { z } from 'zod';
import type { JsonColumnLog } from '../../../sdk.ts';
import { badRequest, conflict, decodeJsonColumn, sm } from '../../../sdk.ts';
import * as repo from '../repo.ts';
import type { TeamDeps } from './deps.ts';

const handoffContextSchema = z.looseObject({
  provenance: storedRunProvenanceSchema.nullish().transform((v) => v ?? undefined),
});

export function handoffRunContext(row: Pick<repo.HandoffRow, 'id' | 'context'>, log: JsonColumnLog): AgentRunContext {
  return decodeJsonColumn(handoffContextSchema, row.context, { ...row.context, provenance: UNTRUSTED_RUN_PROVENANCE }, { log, column: 'team_handoffs.context', rowId: row.id });
}

export function createHandoffStarter(deps: Pick<TeamDeps, 'ctx' | 'db' | 'emit' | 'notify'>) {
  const { ctx, db, emit, notify } = deps;

  async function start(row: repo.HandoffRow): Promise<repo.HandoffRow> {
    const runnerTarget = row.runnerTarget ?? 'my-device';
    if (row.source.kind === 'workflow_step') {
      const workflows = ctx.services.optional('workflows');
      if (!workflows?.handoffStep || !row.source.id || !row.source.nodeId) throw badRequest(sm('workflowModuleUnavailable'));
      await workflows.handoffStep({ runId: row.source.id, nodeId: row.source.nodeId, executorUserId: row.executorId, runnerTarget, maxTurns: row.maxTurns, actingUserId: row.requesterId });
      return (await repo.transition(db, row.id, ['accepted'], 'done', { finished: true })) ?? row;
    }
    const agents = ctx.services.optional('agents');
    if (!agents || !row.agentId) throw badRequest(sm('agentsModuleUnavailable'));
    const context: AgentRunContext = { ...handoffRunContext(row, ctx.log), handoffId: row.id, trigger: 'handoff' };
    const handle = await agents.runAgent(row.agentId, {
      prompt: row.prompt,
      actingUserId: row.requesterId,
      executorUserId: row.executorId,
      runnerTarget,
      ...(row.maxTurns ? { maxTurns: row.maxTurns } : {}),
      context,
      idempotencyKey: `handoff:${row.id}`,
    });
    const waiting = typeof row.context['handedOffRunId'] === 'string' ? row.context['handedOffRunId'] : null;
    if (waiting) await agents.cancelRun?.(waiting, 'Handed off').catch((err: unknown) => ctx.log.warn({ err, runId: waiting }, 'cancelling the handed-off waiting run failed'));
    const deadline = row.maxMinutes ? new Date(Date.now() + row.maxMinutes * 60_000) : null;
    return (await repo.transition(db, row.id, ['accepted'], 'running', { runId: handle.runId, deadlineAt: deadline })) ?? row;
  }

  async function accept(row: repo.HandoffRow, input: { runnerTarget: string; maxTurns: number | null; auto: boolean; actor: Id }): Promise<Handoff> {
    const target = parseRunnerTarget(input.runnerTarget);
    if (!target) throw badRequest(sm('invalidRunner'));
    if (target.kind === 'device') {
      const runners = ctx.services.optional('runners');
      const resolved = runners ? await runners.resolveDevice(row.executorId, row.orgId, input.runnerTarget) : null;
      if (!resolved) throw badRequest(sm('noAccessChosenDeviceChooseServer'));
    }
    const accepted = await repo.transition(db, row.id, ['pending'], 'accepted', { runnerTarget: input.runnerTarget, maxTurns: input.maxTurns, autoAccepted: input.auto, decided: true });
    if (!accepted) throw conflict(sm('requestAlreadyDecided'));
    await ctx.audit({
      orgId: row.orgId,
      actor: input.auto ? { kind: 'system' } : { kind: 'user', id: input.actor },
      action: 'team.handoff.accepted',
      target: row.id,
      data: { requesterId: row.requesterId, executorId: row.executorId, runnerTarget: input.runnerTarget, maxTurns: input.maxTurns, auto: input.auto },
    });
    let started: repo.HandoffRow;
    try {
      started = await start(accepted);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const failed = (await repo.transition(db, row.id, ['accepted'], 'failed', { comment: message, finished: true })) ?? accepted;
      await emit(failed);
      await notify(row.requesterId, { title: sm('notify.handoffStartFailed'), body: message, link: `/team?handoff=${row.id}` });
      throw err;
    }
    const h = await emit(started);
    await notify(row.requesterId, {
      title: input.auto ? sm('notify.handoffAcceptedAuto', { name: h.executorName }) : sm('notify.handoffAccepted', { name: h.executorName }),
      body: h.source.title,
      link: h.runId ? `/agents/runs/${h.runId}` : (h.source.link ?? `/team?handoff=${h.id}`),
    });
    return h;
  }

  return { accept };
}
