import type { Actor, Id, IsoDate, JsonObject, WorkflowDefinition, WorkflowGraph, WorkflowNodeKind, WorkflowRun, WorkflowStep, WorkflowStepStatus } from '@hive/contracts';

/** Client mirrors of the workflows module REST views (apps/server/src/modules/workflows). */

export interface WorkflowListItem extends WorkflowDefinition {
  sourceRef: string | null;
  archivedAt: IsoDate | null;
  stats: { total: number; active: number; lastRunAt: IsoDate | null };
}

export interface GraphIssue {
  level: 'error' | 'warning';
  message: string;
  nodeId?: string;
  edgeId?: string;
}

export interface WorkflowVersionInfo {
  version: number;
  name: string;
  note: string;
  createdBy: Id | null;
  createdAt: IsoDate;
}

export interface WorkflowDetail {
  workflow: WorkflowDefinition & { sourceRef: string | null; archivedAt: IsoDate | null };
  versions: WorkflowVersionInfo[];
  issues: GraphIssue[];
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  graph: WorkflowGraph;
}

export type EdgeStateMap = Record<string, 'taken' | 'skipped'>;

export interface RunStep extends WorkflowStep {
  nodeKind: WorkflowNodeKind;
  meta: JsonObject;
}

export interface RunView extends Omit<WorkflowRun, 'steps'> {
  steps: RunStep[];
  error: string | null;
  workflowName: string;
  edgeStates: EdgeStateMap;
  updatedAt: IsoDate;
}

export interface ApprovalDecisionEntry {
  userId: Id;
  decision: 'approve' | 'reject';
  comment: string | null;
  at: IsoDate;
}

export interface Approval {
  id: Id;
  runId: Id;
  stepId: Id;
  orgId: Id;
  nodeId: string;
  title: string;
  criteria: string;
  approverIds: Id[];
  mode: 'any' | 'all';
  minApprovals?: number | null;
  requiredArtifacts: string[];
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  decisions: ApprovalDecisionEntry[];
  decidedBy: Id | null;
  comment: string | null;
  createdAt: IsoDate;
  decidedAt: IsoDate | null;
}

export interface PendingApproval extends Approval {
  workflowName: string;
  workflowId: Id;
  taskId: Id | null;
  projectId: Id | null;
}

export interface Artifact {
  id: Id;
  runId: Id;
  stepId: Id | null;
  nodeId: string | null;
  name: string;
  title: string;
  docId: Id | null;
  body: string | null;
  createdBy: Actor;
  createdAt: IsoDate;
}

export interface RunDetail {
  run: RunView;
  graph: WorkflowGraph;
  approvals: Approval[];
  artifacts: Artifact[];
  workflow: { id: Id; name: string; version: number; slug: string } | null;
}

export interface CatalogAgent {
  id: Id;
  slug: string;
  name: string;
  avatar: string | null;
  role: string;
  status: string;
}

export interface CatalogMember {
  id: Id;
  name: string;
  email: string;
  avatarUrl: string | null;
  role: string;
}

export interface CatalogAction {
  name: string;
  app: string;
  description: string;
  installed: boolean;
  params: { type?: string; properties?: Record<string, { type?: string; description?: string }>; required?: string[] } | null;
}

/** remote A2A agent (Ustawienia → Agenci A2A) usable in agent steps */
export interface CatalogRemoteAgent {
  id: Id;
  slug: string;
  name: string;
  description: string;
}

export interface Catalog {
  agents: CatalogAgent[];
  members: CatalogMember[];
  actions: CatalogAction[];
  /** absent on servers without the a2a module */
  remoteAgents?: CatalogRemoteAgent[];
}

export interface TaskOption {
  id: Id;
  number: number;
  title: string;
  status: string;
  priority: string;
}

export type { WorkflowStepStatus };

