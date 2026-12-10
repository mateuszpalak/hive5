import type {
  Actor,
  AgentOpinion,
  ApprovalDecisionEntry,
  ChecklistItem,
  EdgeStateMap,
  GateCard,
  GraphIssue,
  Id,
  IsoDate,
  JsonObject,
  WorkflowDefinition,
  WorkflowGraph,
  WorkflowNodeKind,
  WorkflowRun,
  WorkflowStep,
  WorkflowVersionInfo,
} from '@hive/contracts';

export interface WorkflowListItem extends WorkflowDefinition {
  sourceRef: string | null;
  archivedAt: IsoDate | null;
  stats: { total: number; active: number; lastRunAt: IsoDate | null };
}

export interface WorkflowDetail {
  workflow: WorkflowDefinition & { sourceRef: string | null; archivedAt: IsoDate | null };
  versions: WorkflowVersionInfo[];
  issues: GraphIssue[];
}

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

export interface GateAccess {
  canDecide: boolean;
  canApprove: boolean;
  reason: string | null;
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
  checklist?: ChecklistItem[];
  agentOpinions?: AgentOpinion[];
  card?: GateCard | null;
  ciTarget?: { repo: string | null; ref: string | null; pullNumber: number | null } | null;
  deciderIds?: Id[];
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
  gateAccess?: Record<Id, GateAccess>;
  restricted?: boolean;
}

export interface CatalogAgent {
  id: Id;
  slug: string;
  name: string;
  avatar: string | null;
  role: string;
  status: string;
  provider?: string;
  model?: string;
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
  remoteAgents?: CatalogRemoteAgent[];
}

export interface TaskOption {
  id: Id;
  number: number;
  title: string;
  status: string;
  priority: string;
}

export type {
  AgentOpinion,
  ApprovalDecisionEntry,
  ChecklistItem,
  EdgeStateMap,
  GateCard,
  GateRequirement,
  GateRulesResponse,
  GateRulesRow,
  GraphIssue,
  WorkflowStepStatus,
  WorkflowTemplate,
  WorkflowVersionInfo,
} from '@hive/contracts';
