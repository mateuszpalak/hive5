import { parsePayerBlock, providerLabel, roleAtLeast, type DashboardDecision, type DashboardQuery, type Id, type JsonObject, type PayerBlockReason, type ServerMessage } from '@hive/contracts';
import { forbidden, HttpError, sm, type Queryable } from '../../sdk.ts';
import { isRunPrincipal } from './routes/context.ts';
import * as store from './store.ts';
import type { StepOutcome } from './types.ts';

export function payerBlockLogLine(reason: PayerBlockReason, provider: string, error: string): string {
  switch (reason) {
    case 'limit':
      return `The step waits: the ${providerLabel(provider)} limit is used up for the person whose limit the workflow uses; hand it off to someone with free limit`;
    case 'no_account':
      return `The step waits: no connected ${providerLabel(provider)} account for the person whose limit the workflow uses; connect it and try again, or hand it off`;
    case 'no_runner':
      return `The step waits: ${error}`;
  }
}

export function payerBlockedOutcome(input: { reason: PayerBlockReason; payerId: Id; provider: string; agentRunId: Id; agentId: Id; error: string }): StepOutcome {
  const { reason, provider, ...rest } = input;
  const info: JsonObject = { ...rest, payerBlocked: reason, payerProvider: provider };
  return { status: 'blocked', output: info, meta: info };
}

export async function assertPayerMayRetry(db: Queryable, input: { runId: Id; nodeId: string; userId: Id }): Promise<void> {
  const step = (await store.latestSteps(db, input.runId)).find((st) => st.nodeId === input.nodeId);
  const block = step?.status === 'blocked' ? parsePayerBlock(step.meta) : null;
  if (!block) throw new HttpError(409, 'not_waiting', sm('stepNotWaitingForPayer'));
  if (block.payerId !== input.userId) throw forbidden(sm('onlyPayerContinues'));
}

interface PayerBlockedStepRow {
  runId: Id;
  nodeId: string;
  label: string | null;
  meta: JsonObject;
  updatedAt: string;
  projectId: Id | null;
  workflowName: string;
  startedByKind: string;
  startedById: Id | null;
  actingUserId: Id | null;
}

const MAX_LISTED_STEPS = 30;

function payerBlockedSteps(db: Queryable, q: DashboardQuery): Promise<PayerBlockedStepRow[]> {
  return db<PayerBlockedStepRow[]>`
    SELECT s.run_id, s.node_id, s.meta, s.updated_at, r.project_id, r.started_by_kind, r.started_by_id, r.acting_user_id, w.name AS workflow_name,
           (SELECT n ->> 'label' FROM workflow_versions v, jsonb_array_elements(v.graph -> 'nodes') n
            WHERE v.workflow_id = r.workflow_id AND v.version = r.workflow_version AND n ->> 'id' = s.node_id LIMIT 1) AS label
    FROM workflow_steps s JOIN workflow_runs r ON r.id = s.run_id JOIN workflows w ON w.id = r.workflow_id
    WHERE r.org_id = ${q.orgId} AND r.status NOT IN ('succeeded', 'failed', 'cancelled')
      AND s.status = 'blocked' AND s.meta ? 'payerBlocked' AND s.meta ->> 'payerId' = ${q.userId}
      ${q.projectId ? db`AND r.project_id = ${q.projectId}` : db``}
    ORDER BY s.updated_at DESC LIMIT ${MAX_LISTED_STEPS}`;
}

export async function payerBlockedDecisions(db: Queryable, q: DashboardQuery, t: (m: ServerMessage) => string): Promise<DashboardDecision[]> {
  const steps = await payerBlockedSteps(db, q);
  return steps.flatMap((s) => {
    const block = parsePayerBlock(s.meta);
    if (!block) return [];
    const step = s.label || s.nodeId;
    return {
      key: `workflow_blocked:${s.runId}:${s.nodeId}`,
      kind: 'workflow_blocked' as const,
      title: t(sm(`payerBlocked.${block.fix}`, { step, provider: providerLabel(block.provider) })),
      detail: t(sm(`payerBlockedFix.${block.fix}`)),
      link: `/workflows/runs/${s.runId}?gate=${encodeURIComponent(s.nodeId)}`,
      createdAt: s.updatedAt,
      projectId: s.projectId,
      ref: {
        runId: s.runId,
        nodeId: s.nodeId,
        fix: block.fix,
        handoffTitle: `${s.workflowName}: ${step}`,
        canHandOff: String(isRunPrincipal(s, q.userId) || roleAtLeast(q.role, 'admin')),
      },
      from: s.workflowName,
    };
  });
}
