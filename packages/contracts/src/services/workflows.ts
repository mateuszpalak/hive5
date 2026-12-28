import type { LongFlowRequestVia, LongFlowSettingsInput } from '../agent-decisions.ts';
import type { Actor } from '../identity.ts';
import type { ApprovalDecision, WorkflowRun, WorkflowDefinition } from '../workflows.ts';
import type { Id, JsonObject } from '../primitives.ts';
import type { RunProvenance } from '../runs.ts';
import type { GateRulesCard } from '../gates.ts';
import type { RecordBrowserCheckInput, RecordBrowserCheckResult } from '../browser-check.ts';
import type { EvidencePack } from '../evidence.ts';
import type { WorkflowSummary } from '../modules.ts';

export interface StartWorkflowRunInput {
  workflowId: Id;
  orgId: Id;
  projectId?: Id | null;
  taskId?: Id | null;
  context?: JsonObject;
  startedBy: Actor;
  idempotencyKey?: string;
  provenance?: RunProvenance;
  longFlow?: { settings?: LongFlowSettingsInput; via: LongFlowRequestVia };
}

export interface StartWorkflowRevisionInput {
  runId: Id;
  nodeId: string;
  key: string;
  actingUserId: Id;
  via: LongFlowRequestVia;
  requestId: string;
  decisionId?: Id | null;
  comment?: string | null;
  stopRunning?: boolean;
}

export interface WorkflowRunRunningDetails {
  runIds: Id[];
  nodeId: string;
  nodeLabel: string;
}

export interface StartWorkflowRevisionResult {
  run: WorkflowRun;
  stoppedRunIds: Id[];
  replayed: boolean;
}

export interface WorkflowsService {
  startRun(input: StartWorkflowRunInput): Promise<WorkflowRun>;
  startRevision(input: StartWorkflowRevisionInput): Promise<StartWorkflowRevisionResult>;
  approveGate(input: { runId: Id; nodeId: string; decision: ApprovalDecision; comment?: string; actingUserId: Id }): Promise<WorkflowRun>;
  reviewStep(input: { runId: Id; nodeId: string; decision: 'accept' | 'reject' | 'retry'; comment?: string; actingUserId: Id }): Promise<WorkflowRun>;
  getRun(runId: Id): Promise<WorkflowRun | null>;
  cancelRun(input: { runId: Id; actingUserId: Id | null; reason?: string }): Promise<WorkflowRun>;
  getDefinition(workflowId: Id): Promise<WorkflowDefinition | null>;
  getDefinitionBySlug(orgId: Id, slug: string): Promise<WorkflowDefinition | null>;
  listDefinitions(orgId: Id, projectId?: Id | null): Promise<WorkflowSummary[]>;
  listRuns(input: { orgId: Id; workflowId?: Id; taskId?: Id; status?: WorkflowRun['status']; limit?: number }): Promise<WorkflowRun[]>;
  checkStepHandoff(input: { runId: Id; nodeId: string; actingUserId: Id }): Promise<void>;
  handoffStep(input: { runId: Id; nodeId: string; executorUserId: Id; runnerTarget?: string | null; maxTurns?: number | null; actingUserId: Id }): Promise<WorkflowRun>;
  decideGateAsAgent(input: { runId: Id; nodeId: string; agentId: Id; decision: 'approve' | 'reject'; comment?: string; onBehalfOfOwner?: boolean }): Promise<WorkflowRun>;
  gateCardsForTask(taskId: Id): Promise<{ runId: Id; nodeId: string; title: string; card: GateRulesCard }[]>;
  recordBrowserCheck(input: RecordBrowserCheckInput): Promise<RecordBrowserCheckResult>;
  evidencePack(input: { runId: Id; viewerId: Id }): Promise<EvidencePack | null>;
  runLabels(input: { orgId: Id; runIds: Id[] }): Promise<{ id: Id; workflowName: string; status: WorkflowRun['status']; onHold: boolean }[]>;
}
