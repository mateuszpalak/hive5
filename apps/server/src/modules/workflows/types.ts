import type { Actor, Id, IsoDate, JsonObject, WorkflowDefinition, WorkflowGraph, WorkflowRun, WorkflowStep } from '@hive/contracts';

export type { WorkflowArtifact } from '@hive/contracts';

export interface ApprovalDecisionEntry {
  userId: Id;
  decision: 'approve' | 'reject';
  comment: string | null;
  at: IsoDate;
}

export interface WorkflowApproval {
  id: Id;
  runId: Id;
  stepId: Id;
  orgId: Id;
  nodeId: string;
  title: string;
  criteria: string;
  approverIds: Id[];
  mode: 'any' | 'all';
  /** N approvals needed (catalog `minApprovals`); null = `mode` decides */
  minApprovals: number | null;
  requiredArtifacts: string[];
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  decisions: ApprovalDecisionEntry[];
  decidedBy: Id | null;
  comment: string | null;
  createdAt: IsoDate;
  decidedAt: IsoDate | null;
}

export type EdgeStateMap = Record<string, 'taken' | 'skipped'>;

/** Internal step row (WorkflowStep + executor metadata). */
export interface StepRow extends WorkflowStep {
  nodeKind: string;
  meta: JsonObject;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

/** Internal run row. */
export interface RunRow {
  id: Id;
  workflowId: Id;
  workflowVersion: number;
  orgId: Id;
  projectId: Id | null;
  taskId: Id | null;
  status: WorkflowRun['status'];
  context: JsonObject;
  state: { edges: EdgeStateMap };
  startedByKind: Actor['kind'];
  startedById: Id | null;
  actingUserId: Id | null;
  error: string | null;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  updatedAt: IsoDate;
}

/** WorkflowRun as returned by the API (adds a few fields the contract does not have). */
export interface WorkflowRunView extends WorkflowRun {
  error: string | null;
  workflowName: string;
  edgeStates: EdgeStateMap;
  updatedAt: IsoDate;
}

export interface WorkflowVersionInfo {
  version: number;
  name: string;
  note: string;
  createdBy: Id | null;
  createdAt: IsoDate;
}

export interface WorkflowVersionSnapshot extends WorkflowVersionInfo {
  workflowId: Id;
  graph: WorkflowGraph;
}

/** Outcome reported by a node executor. */
export type StepOutcome =
  | { status: 'succeeded'; output: JsonObject; log?: string; /** merged into run.context */ contextPatch?: JsonObject }
  | { status: 'failed'; error: string; output?: JsonObject; log?: string }
  | { status: 'blocked'; output?: JsonObject; meta?: JsonObject; log?: string };
