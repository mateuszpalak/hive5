import type { Actor, Id, IsoDate, JsonObject, RunProvenance, WorkflowGraph, WorkflowRun, WorkflowStep, WorkflowStepReview } from '@hive/contracts';
import type { AgentOpinion, ChecklistItem, GateCard, GateRuleLevels } from './gate-rules.ts';

export type { WorkflowStepReview } from '@hive/contracts';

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
  minApprovals: number | null;
  requiredArtifacts: string[];
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  decisions: ApprovalDecisionEntry[];
  decidedBy: Id | null;
  comment: string | null;
  createdAt: IsoDate;
  decidedAt: IsoDate | null;
  ruleLevels: GateRuleLevels | null;
  checklist: ChecklistItem[];
  agentOpinions: AgentOpinion[];
  card: GateCard | null;
  ciTarget: CiTarget | null;
  deciderIds: Id[];
}

export interface CiTarget {
  repo: string | null;
  ref: string | null;
  pullNumber: number | null;
  repoId?: Id | null;
}

export type EdgeStateMap = Record<string, 'taken' | 'skipped'>;

export interface StepRow extends WorkflowStep {
  idempotencyKey: string | null;
  review: WorkflowStepReview | null;
  nodeKind: string;
  meta: JsonObject;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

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
  idempotencyKey: string | null;
  provenance: RunProvenance | null;
  longFlow: unknown;
  revisionOf: Id | null;
  fromNode: string | null;
  flowId: Id | null;
  revision: unknown;
  error: string | null;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  updatedAt: IsoDate;
}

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

export type StepOutcome =
  | { status: 'succeeded'; output: JsonObject; log?: string; contextPatch?: JsonObject }
  | { status: 'failed'; error: string; output?: JsonObject; log?: string }
  | { status: 'blocked'; output?: JsonObject; meta?: JsonObject; log?: string }
  | { status: 'needs_review'; reason: string; output?: JsonObject; log?: string };

export type { ActionCheckResult } from '@hive/plugin-sdk';
