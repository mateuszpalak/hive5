import type { GateRulesCard } from './gates.ts';
import type { WorkflowLongFlowDefault, WorkflowRunLongFlow } from './agent-decisions.ts';
import type { Id, IsoDate, JsonObject } from './primitives.ts';
import type { Actor } from './identity.ts';
import type { RunProvenance } from './runs.ts';
import type { RunPayer } from './payer.ts';

export const WORKFLOW_NODE_KINDS = ['start', 'end', 'agent', 'approval', 'condition', 'action', 'human_task', 'decision'] as const;

export type WorkflowNodeKind = (typeof WORKFLOW_NODE_KINDS)[number];

export interface WorkflowNode {
  id: string;
  kind: WorkflowNodeKind;
  label: string;
  position: { x: number; y: number };
  config: JsonObject;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  condition?: string;
  label?: string;
}

export interface WorkflowGraph {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export interface WorkflowDefinition {
  id: Id;
  orgId: Id;
  projectId: Id | null;
  slug: string;
  name: string;
  description: string;
  version: number;
  graph: WorkflowGraph;
  source: 'marketplace' | 'custom';
  createdBy: Id | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  longFlow?: WorkflowLongFlowDefault | null;
  runWhere?: string | null;
  needsTask?: boolean;
}

export type WorkflowRunStatus = 'pending' | 'running' | 'blocked' | 'succeeded' | 'failed' | 'cancelled';
export type WorkflowStepStatus = (typeof WORKFLOW_STEP_STATUSES)[number];
export const WORKFLOW_STEP_STATUSES = ['pending', 'running', 'blocked', 'needs_review', 'succeeded', 'failed', 'skipped'] as const;

export interface WorkflowStepReview {
  reason: string;
  requestedAt: IsoDate;
  decision?: 'accept' | 'reject' | 'retry';
  decidedBy?: Id;
  comment?: string;
  decidedAt?: IsoDate;
}

export function workflowStepIdempotencyKey(runId: Id, nodeId: string, attempt: number): string {
  return `${runId}:${nodeId}:${attempt}`;
}

export interface WorkflowStep {
  id: Id;
  runId: Id;
  nodeId: string;
  status: WorkflowStepStatus;
  attempt: number;
  input: JsonObject;
  output: JsonObject | null;
  log: string;
  error: string | null;
  startedAt: IsoDate | null;
  finishedAt: IsoDate | null;
  idempotencyKey?: string | null;
  review?: WorkflowStepReview | null;
  rules?: GateRulesCard | null;
}

export interface WorkflowRun {
  id: Id;
  workflowId: Id;
  workflowVersion: number;
  orgId: Id;
  projectId: Id | null;
  taskId: Id | null;
  status: WorkflowRunStatus;
  context: JsonObject;
  startedBy: Actor;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  steps: WorkflowStep[];
  idempotencyKey?: string | null;
  provenance?: RunProvenance | null;
  payer?: Omit<RunPayer, 'name'> | null;
  stepPayers?: Record<string, Id>;
  longFlow?: WorkflowRunLongFlow | null;
  flowId?: Id;
  revisionOf?: WorkflowRunRevision | null;
  revisions?: WorkflowRunRevisionRef[];
  deviceHold?: 'waiting' | 'blocked' | null;
  restricted?: boolean;
}

export interface WorkflowRunRevision {
  runId: Id;
  nodeId: string;
  key: string;
  previousKey: string | null;
  decisionId: Id | null;
  requestedBy: Id;
  comment: string | null;
}

export interface WorkflowRunRevisionRef {
  id: Id;
  nodeId: string;
  status: WorkflowRunStatus;
  startedAt: IsoDate;
}

export type ApprovalDecision = 'approve' | 'reject';
