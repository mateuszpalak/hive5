import { z } from 'zod';
import type { ProviderInfo, ProviderModel, WorkflowArtifact } from '../modules.ts';
import type { Id, IsoDate, JsonObject } from '../primitives.ts';
import type { RunProvenance } from '../runs.ts';
import type { WorkflowLongFlowDefault, WorkflowRunLongFlow } from '../agent-decisions.ts';
import type { AgentOpinion, ApprovalDecisionEntry, ChecklistItem, GateCard, GateRuleSet, GateRulesResponse, GateRulesRow } from '../gates.ts';
import type { EdgeStateMap, GraphIssue, WorkflowTemplate, WorkflowVersionInfo } from '../workflow-views.ts';
import type { WorkflowDefinition, WorkflowGraph, WorkflowNodeKind, WorkflowRun, WorkflowRunRevision, WorkflowRunRevisionRef, WorkflowStep, WorkflowStepReview } from '../workflows.ts';
import { actorSchema } from '../api-responses.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum, unvalidatedObject } from '../wire-schema.ts';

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

export interface WorkflowRunStep extends WorkflowStep {
  nodeKind: WorkflowNodeKind;
  meta: JsonObject;
}

export interface WorkflowRunViewWire extends Omit<WorkflowRun, 'steps'> {
  steps: WorkflowRunStep[];
  error: string | null;
  workflowName: string;
  edgeStates: EdgeStateMap;
  updatedAt: IsoDate;
}

export interface WorkflowGateAccess {
  canDecide: boolean;
  canApprove: boolean;
  reason: string | null;
}

export interface WorkflowApprovalView {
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

export interface WorkflowPendingApproval extends WorkflowApprovalView {
  workflowName: string;
  workflowId: Id;
  taskId: Id | null;
  projectId: Id | null;
}

export interface WorkflowRunDetail {
  run: WorkflowRunViewWire;
  graph: WorkflowGraph;
  approvals: WorkflowApprovalView[];
  artifacts: WorkflowArtifact[];
  workflow: { id: Id; name: string; version: number; slug: string } | null;
  gateAccess?: Record<Id, WorkflowGateAccess>;
  restricted?: boolean;
}

export interface WorkflowCatalogAgent {
  id: Id;
  slug: string;
  name: string;
  avatar: string | null;
  role: string;
  status: string;
  provider?: string;
  model?: string;
}

export interface WorkflowCatalogMember {
  id: Id;
  name: string;
  email: string;
  avatarUrl: string | null;
  role: string;
}

export interface WorkflowCatalogAction {
  name: string;
  app: string;
  description: string;
  installed: boolean;
  params: { type?: string; properties?: Record<string, { type?: string; description?: string }>; required?: string[] } | null;
}

export interface WorkflowCatalogRemoteAgent {
  id: Id;
  slug: string;
  name: string;
  description: string;
}

export interface WorkflowCatalog {
  agents: WorkflowCatalogAgent[];
  members: WorkflowCatalogMember[];
  actions: WorkflowCatalogAction[];
  remoteAgents?: WorkflowCatalogRemoteAgent[];
}

export interface WorkflowTaskOption {
  id: Id;
  number: number;
  title: string;
  status: string;
  priority: string;
}

export interface WorkflowTaskGateCard {
  runId: Id;
  nodeId: string;
  title: string;
  workflowName: string;
  card: GateCard;
  pullRequest?: { repo: string; number: number };
}

export interface WorkflowVersionSnapshot {
  version: number;
  graph: WorkflowGraph;
}

const text = z.string();
const nullableId = idSchema.nullable();
const nullableDate = isoDateSchema.nullable();
const count = z.number().int().nonnegative();
const json = unvalidatedObject<JsonObject>();
const graph = unvalidatedObject<WorkflowGraph>();

const NODE_KINDS = ['start', 'end', 'agent', 'approval', 'condition', 'action', 'human_task', 'decision'] as const satisfies readonly WorkflowNodeKind[];

const issueSchema = conforms<GraphIssue>()(z.looseObject({ level: tolerantEnum(['error', 'warning'], 'warning'), message: text, nodeId: text.optional(), edgeId: text.optional() }));
const issues = z.array(issueSchema);

const versionInfoSchema = conforms<WorkflowVersionInfo>()(z.looseObject({ version: z.number().int(), name: text, note: text, createdBy: nullableId, createdAt: isoDateSchema }));

const definitionShape = {
  id: idSchema,
  orgId: idSchema,
  projectId: nullableId,
  slug: text,
  name: text,
  description: text,
  version: z.number().int(),
  graph,
  source: tolerantEnum(['marketplace', 'custom'], 'custom'),
  createdBy: nullableId,
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
  longFlow: unvalidatedObject<WorkflowLongFlowDefault>().nullable().optional(),
  runWhere: z.string().nullable().optional(),
  sourceRef: z.string().nullable(),
  archivedAt: nullableDate,
};

const workflowSchema = conforms<WorkflowDetail['workflow']>()(z.looseObject(definitionShape));

export const workflowResponseSchema = conforms<{ workflow: WorkflowDetail['workflow'] }>()(z.looseObject({ workflow: workflowSchema }));

export const workflowSaveResponseSchema = conforms<{ workflow: WorkflowDetail['workflow']; issues: GraphIssue[] }>()(z.looseObject({ workflow: workflowSchema, issues }));

export const workflowListResponseSchema = conforms<{ workflows: WorkflowListItem[] }>()(
  z.looseObject({
    workflows: z.array(z.looseObject({ ...definitionShape, stats: z.looseObject({ total: count, active: count, lastRunAt: nullableDate }) })),
  }),
);

export const workflowDetailSchema = conforms<WorkflowDetail>()(z.looseObject({ workflow: workflowSchema, versions: z.array(versionInfoSchema), issues }));

export const workflowVersionResponseSchema = conforms<{ version: WorkflowVersionSnapshot }>()(z.looseObject({ version: z.looseObject({ version: z.number().int(), graph }) }));

export const workflowTemplatesResponseSchema = conforms<{ templates: WorkflowTemplate[] }>()(z.looseObject({ templates: z.array(z.looseObject({ id: text, name: text, description: text, graph })) }));

export const workflowIssuesResponseSchema = conforms<{ issues: GraphIssue[] }>()(z.looseObject({ issues }));

const actionParams = unvalidatedObject<NonNullable<WorkflowCatalogAction['params']>>();

export const workflowCatalogSchema = conforms<WorkflowCatalog>()(
  z.looseObject({
    agents: z.array(z.looseObject({ id: idSchema, slug: text, name: text, avatar: z.string().nullable(), role: text, status: text, provider: text.optional(), model: text.optional() })),
    members: z.array(z.looseObject({ id: idSchema, name: text, email: text, avatarUrl: z.string().nullable(), role: text })),
    actions: z.array(
      z.looseObject({
        name: text,
        app: text,
        description: text,
        installed: z.boolean(),
        params: z.unknown().transform((v) => {
          const r = actionParams.safeParse(v);
          return r.success ? r.data : null;
        }),
      }),
    ),
    remoteAgents: z.array(z.looseObject({ id: idSchema, slug: text, name: text, description: text })).optional(),
  }),
);

const providerSchema = conforms<ProviderInfo>()(
  z.looseObject({
    id: text,
    name: text,
    description: text,
    version: text,
    latestVersion: text,
    versions: z.array(text),
    updateAvailable: z.boolean(),
    available: z.boolean(),
    status: tolerantEnum(['stable', 'experimental', 'coming_soon'], 'experimental'),
    login: tolerantEnum(['cli_code', 'device_code', 'api_key', 'oauth', 'none'], 'none'),
    models: z.array(conforms<ProviderModel>()(z.looseObject({ id: text, label: text }))),
    changelog: z.array(z.looseObject({ version: text, date: text.optional(), notes: text })),
    installed: z.boolean().optional(),
    icon: z.string().nullable().optional(),
    planMode: z.boolean().optional(),
  }),
);

export const workflowProvidersResponseSchema = conforms<{ providers: ProviderInfo[] }>()(z.looseObject({ providers: z.array(providerSchema) }));

const stepSchema = conforms<WorkflowRunStep>()(
  z.looseObject({
    id: idSchema,
    runId: idSchema,
    nodeId: text,
    nodeKind: tolerantEnum(NODE_KINDS, 'action'),
    status: tolerantEnum(['pending', 'running', 'blocked', 'needs_review', 'succeeded', 'failed', 'skipped'], 'pending'),
    attempt: z.number().int(),
    input: json,
    output: json.nullable(),
    log: text,
    error: z.string().nullable(),
    meta: json.default({}),
    startedAt: nullableDate,
    finishedAt: nullableDate,
    idempotencyKey: z.string().nullable().optional(),
    review: unvalidatedObject<WorkflowStepReview>().nullable().optional(),
    rules: unvalidatedObject<NonNullable<WorkflowStep['rules']>>().nullable().optional(),
  }),
);

const runViewSchema = conforms<WorkflowRunViewWire>()(
  z.looseObject({
    id: idSchema,
    workflowId: idSchema,
    workflowVersion: z.number().int(),
    orgId: idSchema,
    projectId: nullableId,
    taskId: nullableId,
    status: tolerantEnum(['pending', 'running', 'blocked', 'succeeded', 'failed', 'cancelled'], 'pending'),
    context: json,
    startedBy: actorSchema,
    startedAt: isoDateSchema,
    finishedAt: nullableDate,
    steps: z.array(stepSchema),
    error: z.string().nullable(),
    workflowName: text,
    edgeStates: z.record(z.string(), tolerantEnum(['taken', 'skipped'], 'skipped')),
    updatedAt: isoDateSchema,
    idempotencyKey: z.string().nullable().optional(),
    provenance: unvalidatedObject<RunProvenance>().nullable().optional(),
    longFlow: unvalidatedObject<WorkflowRunLongFlow>().nullable().optional(),
    flowId: idSchema.optional(),
    revisionOf: unvalidatedObject<WorkflowRunRevision>().nullable().optional(),
    revisions: z.array(unvalidatedObject<WorkflowRunRevisionRef>()).optional(),
    deviceHold: tolerantEnum(['waiting', 'blocked'], null).nullable().optional(),
    restricted: z.boolean().optional(),
  }),
);

export const workflowRunResponseSchema = conforms<{ run: WorkflowRunViewWire }>()(z.looseObject({ run: runViewSchema }));

export const workflowRunsResponseSchema = conforms<{ runs: WorkflowRunViewWire[] }>()(z.looseObject({ runs: z.array(runViewSchema) }));

const approvalShape = {
  id: idSchema,
  runId: idSchema,
  stepId: idSchema,
  orgId: idSchema,
  nodeId: text,
  title: text,
  criteria: text,
  approverIds: z.array(idSchema),
  mode: tolerantEnum(['any', 'all'], 'all'),
  minApprovals: z.number().int().nullable().optional(),
  requiredArtifacts: z.array(text),
  status: tolerantEnum(['pending', 'approved', 'rejected', 'cancelled'], 'pending'),
  decisions: z.array(unvalidatedObject<ApprovalDecisionEntry>()),
  decidedBy: nullableId,
  comment: z.string().nullable(),
  createdAt: isoDateSchema,
  decidedAt: nullableDate,
  checklist: z.array(unvalidatedObject<ChecklistItem>()).optional(),
  agentOpinions: z.array(unvalidatedObject<AgentOpinion>()).optional(),
  card: unvalidatedObject<GateCard>().nullable().optional(),
  ciTarget: z.looseObject({ repo: z.string().nullable(), ref: z.string().nullable(), pullNumber: z.number().int().nullable() }).nullable().optional(),
  deciderIds: z.array(idSchema).optional(),
};

const approvalSchema = conforms<WorkflowApprovalView>()(z.looseObject(approvalShape));

export const workflowPendingApprovalsResponseSchema = conforms<{ approvals: WorkflowPendingApproval[] }>()(
  z.looseObject({ approvals: z.array(z.looseObject({ ...approvalShape, workflowName: text, workflowId: idSchema, taskId: nullableId, projectId: nullableId })) }),
);

const artifactSchema = conforms<WorkflowArtifact>()(
  z.looseObject({
    id: idSchema,
    runId: idSchema,
    stepId: nullableId,
    nodeId: z.string().nullable(),
    name: text,
    title: text,
    docId: nullableId,
    body: z.string().nullable(),
    createdBy: actorSchema,
    createdAt: isoDateSchema,
  }),
);

export const workflowRunDetailSchema = conforms<WorkflowRunDetail>()(
  z.looseObject({
    run: runViewSchema,
    graph,
    approvals: z.array(approvalSchema),
    artifacts: z.array(artifactSchema),
    workflow: z.looseObject({ id: idSchema, name: text, version: z.number().int(), slug: text }).nullable(),
    gateAccess: z.record(z.string(), z.looseObject({ canDecide: z.boolean(), canApprove: z.boolean(), reason: z.string().nullable() })).optional(),
    restricted: z.boolean().optional(),
  }),
);

export const workflowProjectTasksResponseSchema = conforms<{ tasks: WorkflowTaskOption[]; available: boolean }>()(
  z.looseObject({ tasks: z.array(z.looseObject({ id: idSchema, number: z.number().int(), title: text, status: text, priority: text })), available: z.boolean() }),
);

const gateRulesRowSchema = conforms<GateRulesRow>()(
  z.looseObject({ orgId: idSchema, projectId: nullableId, rules: unvalidatedObject<GateRuleSet>(), updatedBy: nullableId, updatedAt: isoDateSchema }),
);

export const workflowGateRulesResponseSchema = conforms<GateRulesResponse>()(z.looseObject({ org: gateRulesRowSchema.nullable(), projects: z.array(gateRulesRowSchema), canEdit: z.boolean() }));

export const workflowGateRulesRowResponseSchema = conforms<{ rules: GateRulesRow }>()(z.looseObject({ rules: gateRulesRowSchema }));

export const workflowTaskGateCardsResponseSchema = conforms<{ gates: WorkflowTaskGateCard[] }>()(
  z.looseObject({
    gates: z.array(
      z.looseObject({
        runId: idSchema,
        nodeId: text,
        title: text,
        workflowName: text,
        card: unvalidatedObject<GateCard>(),
        pullRequest: z.looseObject({ repo: text, number: z.number().int() }).optional(),
      }),
    ),
  }),
);
