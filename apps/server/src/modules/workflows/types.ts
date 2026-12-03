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
  /** N approvals needed (catalog `minApprovals`); null = `mode` decides */
  minApprovals: number | null;
  requiredArtifacts: string[];
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  decisions: ApprovalDecisionEntry[];
  decidedBy: Id | null;
  comment: string | null;
  createdAt: IsoDate;
  decidedAt: IsoDate | null;
  // ---- v3 (PLAN §15.1 p.3a, p.12) ----------------------------------------------------------
  /** rule levels snapshotted when the gate opened (null for gates opened before v3) */
  ruleLevels: GateRuleLevels | null;
  checklist: ChecklistItem[];
  /** decisions of agents: shown, never counted */
  agentOpinions: AgentOpinion[];
  /** last evaluated rules card */
  card: GateCard | null;
  /** commit / PR whose CI checks are required */
  ciTarget: CiTarget | null;
  /** people besides approverIds who may decide (required people / roles) */
  deciderIds: Id[];
}

export interface CiTarget {
  repo: string | null;
  ref: string | null;
  pullNumber: number | null;
  /**
   * PLQ-457 (D36): the project repository of the target (server-derived: a webhook payload's
   * `repoId`, or a node's `ciRepo` given as a repository slug). Absent on gates opened before.
   */
  repoId?: Id | null;
}

export type EdgeStateMap = Record<string, 'taken' | 'skipped'>;

/** Internal step row (WorkflowStep + executor metadata). */
export interface StepRow extends WorkflowStep {
  idempotencyKey: string | null;
  review: WorkflowStepReview | null;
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
  /** v2: key given to startRun (a second start with it returns this run) */
  idempotencyKey: string | null;
  /** v3: why the run started (null before v3) */
  provenance: RunProvenance | null;
  /** PLQ-561 (D57): the run's "Decide and report" mode (stored WorkflowRunLongFlow; null: `ask`), read with `runLongFlowOf` */
  longFlow: unknown;
  /** PLQ-561 part 6 (D57): the run this one revises (migration 511) */
  revisionOf: Id | null;
  /** PLQ-561 part 6: the decision point the revision starts from */
  fromNode: string | null;
  /** PLQ-561 part 6: the flow the run belongs to (null: the run itself), read with `flowIdOf` */
  flowId: Id | null;
  /** PLQ-561 part 6: the change that started the revision (stored RevisionInfo) */
  revision: unknown;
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
  | { status: 'blocked'; output?: JsonObject; meta?: JsonObject; log?: string }
  /** a person must check the step (e.g. an action interrupted by a crash whose effect is unknown) */
  | { status: 'needs_review'; reason: string; output?: JsonObject; log?: string };

/**
 * Result of asking an integration whether an action attempt (by idempotency key) already
 * happened: `found` → the step succeeds with `output`, `not_found` → provably not executed (or
 * safe to repeat) → run it again, `unknown` → a person decides (`needs_review`).
 */
export type { ActionCheckResult } from '@hive/plugin-sdk';
