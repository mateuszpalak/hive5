import {
  MAX_REVIEWERS,
  provenanceHasOwnerAuthority,
  reviewerSpecsSchema,
  workflowStepTitle,
  type AgentRunContext,
  type AuthorModel,
  type Id,
  type JsonObject,
  type LongFlowRequest,
  type ReviewerSpec,
  type RunProvenance,
} from '@hive/contracts';
import { toStr } from '../expression.ts';
import { stepLongFlowRequest } from '../long-flow.ts';
import { flowIdOf } from '../revision.ts';
import * as store from '../store.ts';
import { runLongFlowOf } from '../store.ts';
import type { RunRow, StepOutcome } from '../types.ts';
import type { ExecContext } from './context.ts';
import { s } from './util.ts';

function lastRejection(scope: Record<string, unknown>): string | null {
  const r = scope['lastRejection'];
  if (r && typeof r === 'object' && typeof (r as Record<string, unknown>)['comment'] === 'string') return (r as Record<string, string>)['comment'] || null;
  return null;
}

export function buildAgentPrompt(ec: Pick<ExecContext, 'input' | 'scope' | 'step' | 'workflowName' | 'node'>): string {
  const instruction = s(ec.input['instruction']) || `Carry out the step "${ec.node.label || ec.node.id}" of the workflow "${ec.workflowName}".`;
  const parts = [instruction];
  const task = ec.scope['task'] as Record<string, unknown> | undefined;
  const ctxLines: string[] = [`Workflow: ${ec.workflowName}`, `Step: ${ec.node.label || ec.node.id}`];
  if (task && typeof task === 'object' && task['title']) {
    ctxLines.push(`Task: ${toStr(task['title'])}${task['number'] ? ` (#${toStr(task['number'])})` : ''}`);
    if (s(task['description'])) ctxLines.push(`Task description:\n${s(task['description'])}`);
  }
  if (ec.step.attempt > 1) {
    const rej = lastRejection(ec.scope);
    if (rej) ctxLines.push(`The previous version was rejected with the comment:\n${rej}\nTake these notes into account.`);
  }
  if (ec.input['includeContext'] !== false) parts.push(`---\nRun context:\n${ctxLines.join('\n')}`);
  return parts.join('\n\n');
}

function stepRunTitle(ec: Pick<ExecContext, 'scope' | 'workflowName' | 'node'>): string {
  const task = ec.scope['task'] as Record<string, unknown> | null | undefined;
  return workflowStepTitle({ workflow: ec.workflowName, step: ec.node.label || ec.node.id, task: task ? toStr(task['title'] ?? '') : null });
}

export function stepRunContext(ec: Pick<ExecContext, 'run' | 'scope' | 'workflowName' | 'node'>): AgentRunContext {
  return {
    ...(ec.run.projectId ? { projectId: ec.run.projectId } : {}),
    ...(ec.run.taskId ? { taskId: ec.run.taskId } : {}),
    workflowRunId: ec.run.id,
    workflowNodeId: ec.node.id,
    runTitle: stepRunTitle(ec),
  };
}

export function agentStepAuthority(run: Pick<RunRow, 'id' | 'provenance'>): RunProvenance {
  return { kind: 'workflow', sourceId: run.id, onBehalfOfOwner: provenanceHasOwnerAuthority(run.provenance) };
}

export function stepReviewers(input: JsonObject): { ok: true; specs: ReviewerSpec[] | null | undefined } | { ok: false; error: string } {
  const raw = input['reviewers'];
  if (raw === undefined || raw === null) return { ok: true, specs: undefined };
  if (!Array.isArray(raw)) return { ok: false, error: 'The step reviewers must be a list' };
  if (raw.length === 0) return { ok: true, specs: null };
  const parsed = reviewerSpecsSchema.safeParse(raw);
  return parsed.success ? { ok: true, specs: parsed.data } : { ok: false, error: `The step reviewers are not valid (at most ${MAX_REVIEWERS})` };
}

export function stepAuthors(ec: Pick<ExecContext, 'input' | 'scope' | 'idx' | 'node'>): AuthorModel[] {
  const steps = (ec.scope['steps'] ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const of = (nodeId: string): AuthorModel | null => {
    const st = steps[nodeId];
    const out = (st?.['output'] ?? {}) as Record<string, unknown>;
    if (st?.['status'] !== 'succeeded' || typeof out['provider'] !== 'string' || !out['provider']) return null;
    return { provider: out['provider'], model: typeof out['model'] === 'string' ? out['model'] : null };
  };
  const named = s(ec.input['authorStep']);
  if (named) {
    const one = of(named);
    return one ? [one] : [];
  }
  const out: AuthorModel[] = [];
  for (const node of ec.idx.nodes.values()) {
    if (node.id === ec.node.id || node.kind !== 'agent') continue;
    if (node.config['workspace'] !== 'task_worktree' || node.config['reviewers'] !== undefined) continue;
    const a = of(node.id);
    if (a) out.push(a);
  }
  return out;
}

export async function stepLongFlow(
  ec: Pick<ExecContext, 'ctx' | 'run' | 'log'>,
  opts: { planStop: boolean; executorUserId?: Id | null; startingRuns?: number; providers?: string[] },
): Promise<{ ok: true; request: LongFlowRequest | undefined } | { ok: false; outcome: StepOutcome }> {
  const longFlow = runLongFlowOf(ec.run);
  if (!longFlow) return { ok: true, request: undefined };
  if (opts.executorUserId && opts.executorUserId !== longFlow.enabledBy) {
    ec.log('Another person runs this step (handoff): "Decide and report" is off for it, the agent asks');
    return { ok: true, request: undefined };
  }
  const agents = ec.ctx.services.optional('agents');
  if (agents) {
    const check = await agents.checkFlowBudget({
      orgId: ec.run.orgId,
      flowId: flowIdOf(ec.run),
      payerId: ec.run.actingUserId ?? longFlow.enabledBy,
      budget: longFlow.settings.budget,
      ...(opts.providers?.length ? { providers: opts.providers } : {}),
      workflowRunId: ec.run.id,
      startingRuns: Math.max(1, opts.startingRuns ?? 1),
    });
    if (!check.allowed) {
      const hits = (check.flow.stop?.hits ?? []).map((h) => h.limit);
      ec.log(`The flow reached its "Decide and report" budget${hits.length ? ` (${hits.join(', ')})` : ''}: the run waits for the payer or an admin ("Continue" or "End")`);
      const info: JsonObject = { flowBudgetParked: true, flowId: flowIdOf(ec.run) };
      return { ok: false, outcome: { status: 'blocked', output: info, meta: info } };
    }
  }
  const planStop = opts.planStop && longFlow.settings.planFirstAtStart ? await store.claimPlanStop(ec.ctx.db, ec.run.id) : false;
  return { ok: true, request: stepLongFlowRequest(flowIdOf(ec.run), longFlow, planStop) };
}
