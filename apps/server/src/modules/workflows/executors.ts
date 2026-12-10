import type { JsonObject, WorkflowNode, WorkflowNodeKind } from '@hive/contracts';
import { renderDeep } from './template.ts';
import { actionExecutor } from './executors/action.ts';
import { agentExecutor } from './executors/agent.ts';
import { approvalExecutor } from './executors/approval.ts';
import { conditionExecutor } from './executors/condition.ts';
import type { Executor } from './executors/context.ts';
import { decisionExecutor } from './executors/decision.ts';
import { endExecutor } from './executors/end.ts';
import { humanTaskExecutor } from './executors/human-task.ts';
import { startExecutor } from './executors/start.ts';

export { actionParams, checkActionEffect, checkAppAction } from './executors/action.ts';
export { BUILTIN_ACTIONS } from './executors/builtin-actions.ts';
export type { ExecContext, Executor } from './executors/context.ts';
export { buildDecisionPrompt, parseRecommendation, type DecisionRecommendation } from './executors/decision.ts';
export { rejectPathExists, resolveApprovers } from './executors/approval.ts';
export { artifactSpec, describeEvent, extractJsonBlock, type ArtifactSpec } from './executors/output.ts';
export { decodeRunnerHold, encodeRunnerHold, notifyRunnerBlocked, runnerHoldJson, stepRunnerHold } from './executors/runner-hold.ts';
export { agentStepAuthority } from './executors/step-setup.ts';

export const EXECUTORS = {
  start: startExecutor,
  end: endExecutor,
  condition: conditionExecutor,
  agent: agentExecutor,
  action: actionExecutor,
  approval: approvalExecutor,
  human_task: humanTaskExecutor,
  decision: decisionExecutor,
} satisfies Record<WorkflowNodeKind, Executor>;

export function renderInput(node: WorkflowNode, scope: Record<string, unknown>): { input: JsonObject; missing: string[]; errors: string[] } {
  const report = { missing: [] as string[], errors: [] as string[] };
  const cfg = { ...node.config };
  if (node.kind === 'condition') return { input: cfg, ...report };
  const input = renderDeep(cfg, scope, report) as JsonObject;
  return { input, ...report };
}
