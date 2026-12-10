import { payerBlockReason, type Id, type JsonObject, type TeamLimitsResponse } from '@hive/contracts';
import { sm } from '../../../sdk.ts';
import * as repo from '../repo.ts';
import type { TeamDeps } from './deps.ts';

type HandoffLifecycleDeps = Pick<TeamDeps, 'ctx' | 'db' | 'moduleOn' | 'notify' | 'emit'> & {
  limits(orgId: Id, viewerId: Id): Promise<TeamLimitsResponse>;
};

export function createHandoffLifecycle(deps: HandoffLifecycleDeps) {
  const { ctx, db, moduleOn, notify, emit, limits } = deps;

  return {
    async onRunFinished(input: { runId: Id; status: string; result: string | null; error: string | null }): Promise<void> {
      const row = await repo.handoffByRun(db, input.runId);
      if (row) {
        const run = await ctx.services
          .optional('agents')
          ?.getRun(input.runId)
          .catch(() => null);
        const usage = run?.usage ? { inputTokens: run.usage.inputTokens, outputTokens: run.usage.outputTokens, ...(run.usage.costUsd !== undefined ? { costUsd: run.usage.costUsd } : {}) } : null;
        const ok = input.status === 'succeeded';
        const done = await repo.transition(db, row.id, ['running', 'accepted'], ok ? 'done' : 'failed', { usage, comment: ok ? null : (input.error ?? input.status), finished: true });
        if (!done) return;
        await ctx.audit({
          orgId: row.orgId,
          actor: { kind: 'system' },
          action: 'team.handoff.finished',
          target: row.id,
          data: { status: input.status, runId: input.runId, requesterId: row.requesterId, executorId: row.executorId, usage: usage as JsonObject | null },
        });
        const h = await emit(done);
        await notify(row.requesterId, {
          title: ok ? sm('notify.handoffDone', { name: h.executorName }) : sm('notify.handoffFailed', { name: h.executorName }),
          body: (ok ? input.result : input.error)?.slice(0, 200) ?? '',
          link: `/agents/runs/${input.runId}`,
        });
        const chat = ctx.services.optional('chat');
        const { channelId, threadId, conversationId } = row.source;
        if (ok && chat && row.source.kind === 'chat' && channelId && row.agentId && input.result?.trim()) {
          const message = {
            channelId,
            threadId: threadId ?? null,
            author: { kind: 'agent' as const, id: row.agentId },
            body: input.result,
            orgId: row.orgId,
            onBehalfOf: row.requesterId,
            metadata: { handoffId: row.id, agentRunId: input.runId, executorId: row.executorId, payerId: row.executorId },
          };
          await chat
            .postMessage({ ...message, conversationId: conversationId ?? null })
            .catch((err: unknown) => (conversationId ? chat.postMessage(message) : Promise.reject(err)))
            .catch((err: unknown) => ctx.log.warn({ err, handoffId: row.id }, 'posting the handoff result failed'));
        }
        return;
      }
      const blocked = input.status === 'failed' ? payerBlockReason(input.error) : null;
      if (!blocked) return;
      const run = await ctx.services
        .optional('agents')
        ?.getRun(input.runId)
        .catch(() => null);
      if (!run || run.executorUserId) return;
      if (!(await moduleOn(run.orgId))) return;
      const { suggestedUserId, members } = await limits(run.orgId, run.actingUserId);
      const best = members.find((m) => m.userId === suggestedUserId);
      await notify(run.actingUserId, {
        title: blocked === 'limit' ? sm('notify.limitUsedUp') : blocked === 'no_runner' ? sm('notify.noRunner') : sm('notify.noClaudeAccount'),
        body: best ? sm('notify.handoffSuggest', { name: best.name, available: best.available ?? 0 }) : sm('notify.handoffCheckTeam'),
        link: typeof run.context.workflowRunId === 'string' && run.context.workflowRunId ? `/workflows/runs/${run.context.workflowRunId}` : `/agents/runs/${run.id}?handoff=1`,
      });
    },

    async sweep() {
      for (const row of await repo.expirePending(db)) {
        await emit(row);
        await notify(row.requesterId, { title: sm('notify.handoffExpired'), body: row.source.title, link: `/team?handoff=${row.id}` });
      }
      for (const row of await repo.pastDeadline(db)) {
        if (row.runId)
          await ctx.services
            .optional('agents')
            ?.cancelRun?.(row.runId, `The request time limit was exceeded (${row.maxMinutes} min)`)
            .catch(() => {});
      }
    },
  };
}
