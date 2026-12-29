import { isRunTerminal, type Id, type RunStatus } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { conflict, sm } from '../../sdk.ts';

export async function eraseConversationRuns(ctx: ModuleContext, input: { orgId: Id; conversationId: Id }): Promise<{ runs: number }> {
  const runs = await ctx.db<{ id: Id; status: RunStatus; runner: string; resumeReleasedAt: string | null }[]>`
    SELECT id, status, runner, resume_released_at FROM agent_runs
    WHERE org_id = ${input.orgId} AND context ->> 'conversationId' = ${input.conversationId}`;
  if (runs.some((r) => !isRunTerminal(r.status))) {
    throw conflict(sm('conversationRunActive'));
  }
  if (runs.length === 0) return { runs: 0 };
  const ids = runs.map((r) => r.id);
  await ctx.db.begin(async (tx) => {
    await tx`DELETE FROM agent_run_events WHERE run_id = ANY(${ids}::uuid[])`;
    await tx`DELETE FROM agent_approvals WHERE run_id = ANY(${ids}::uuid[])`;
    await tx`DELETE FROM agent_run_plans WHERE run_id = ANY(${ids}::uuid[])`;
    await tx`DELETE FROM agent_run_decisions WHERE run_id = ANY(${ids}::uuid[])`;
    await tx`DELETE FROM agent_diff_comments WHERE run_id = ANY(${ids}::uuid[])`;
    await tx`DELETE FROM agent_review_questions WHERE run_id = ANY(${ids}::uuid[])`;
    await tx`DELETE FROM agent_review_opinions WHERE run_id = ANY(${ids}::uuid[])`;
    await tx`DELETE FROM agent_review_flows WHERE run_id = ANY(${ids}::uuid[])`;
    await tx`DELETE FROM agent_run_shares WHERE run_id = ANY(${ids}::uuid[])`;
    await tx`DELETE FROM agent_run_tokens WHERE run_id = ANY(${ids}::uuid[])`;
    await tx`
      UPDATE agent_runs SET
        prompt = '', result = NULL, error = NULL, cwd = NULL, session_cwd = NULL, runner_job = NULL,
        provider_session_id = NULL, core_session_id = NULL, event_count = 0,
        resume_released_at = coalesce(resume_released_at, now()),
        context = jsonb_strip_nulls(jsonb_build_object(
          'channelId', context -> 'channelId', 'projectId', context -> 'projectId',
          'trigger', context -> 'trigger', 'provenance', context -> 'provenance', 'contentDeleted', true))
      WHERE id = ANY(${ids}::uuid[])`;
    await tx`
      UPDATE agents SET line_emoji = NULL, line_text = NULL, line_expires_at = NULL, line_set_at = NULL, line_run_id = NULL
      WHERE line_run_id = ANY(${ids}::uuid[])`;
  });
  const runners = ctx.services.optional('runners');
  for (const r of runs) {
    if (r.resumeReleasedAt || !r.runner.startsWith('device:')) continue;
    try {
      runners?.releaseRun(r.runner.slice('device:'.length), r.id);
    } catch (err) {
      ctx.log.warn({ err, runId: r.id }, 'run.release for a deleted conversation failed');
    }
  }
  return { runs: ids.length };
}
