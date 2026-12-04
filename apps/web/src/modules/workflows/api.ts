import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import './types';
import {
  workflowDraftResponseSchema,
  type GateRuleSet,
  type Id,
  type JsonObject,
  type LongFlowSettingsInput,
  type ProviderInfo,
  type WorkflowDraftRequest,
  type WorkflowDraftResponse,
  type WorkflowGraph,
} from '@hive/contracts';
import { api, useSession, useWsEvent, useWsTopic } from '@/shell';
import type { Catalog, GateRulesResponse, GateRulesRow, GraphIssue, PendingApproval, RunDetail, RunStep, RunView, TaskOption, WorkflowDetail, WorkflowListItem, WorkflowTemplate } from './types';

const BASE = '/api/workflows';

export const wfKeys = {
  all: ['workflows'] as const,
  list: (orgId: Id) => ['workflows', 'list', orgId] as const,
  detail: (id: Id) => ['workflows', 'detail', id] as const,
  version: (id: Id, version: number) => ['workflows', 'version', id, version] as const,
  templates: ['workflows', 'templates'] as const,
  catalog: (orgId: Id) => ['workflows', 'catalog', orgId] as const,
  providers: (orgId: Id) => ['workflows', 'providers', orgId] as const,
  runs: (orgId: Id, filter: RunsFilter) => ['workflows', 'runs', orgId, filter] as const,
  runsAll: ['workflows', 'runs'] as const,
  run: (runId: Id) => ['workflows', 'run', runId] as const,
  approvals: (orgId: Id) => ['workflows', 'approvals', orgId] as const,
  tasks: (projectId: Id) => ['workflows', 'tasks', projectId] as const,
  gateRules: (orgId: Id) => ['workflows', 'gate-rules', orgId] as const,
};

export interface RunsFilter {
  workflowId?: Id;
  /** a project id, or `none` = runs without a project */
  projectId?: Id | 'none';
  taskId?: Id;
  status?: string;
  limit?: number;
}

// ---- queries -------------------------------------------------------------------------------

export function useWorkflows() {
  const { org } = useSession();
  return useQuery({
    queryKey: wfKeys.list(org.id),
    queryFn: () => api.get<{ workflows: WorkflowListItem[] }>(BASE).then((r) => r.workflows),
  });
}

export function useWorkflow(id: Id) {
  return useQuery({ queryKey: wfKeys.detail(id), queryFn: () => api.get<WorkflowDetail>(`${BASE}/${id}`) });
}

export function useWorkflowVersion(id: Id, version: number | null) {
  return useQuery({
    queryKey: wfKeys.version(id, version ?? 0),
    queryFn: () => api.get<{ version: { graph: WorkflowGraph; version: number } }>(`${BASE}/${id}/versions/${version}`).then((r) => r.version),
    enabled: version !== null,
  });
}

export function useTemplates() {
  return useQuery({ queryKey: wfKeys.templates, queryFn: () => api.get<{ templates: WorkflowTemplate[] }>(`${BASE}/templates`).then((r) => r.templates), staleTime: Infinity });
}

export function useCatalog() {
  const { org } = useSession();
  return useQuery({ queryKey: wfKeys.catalog(org.id), queryFn: () => api.get<Catalog>(`${BASE}/catalog`), staleTime: 60_000 });
}

/** PLQ-539: the agent providers and their models (step provider / model pickers) */
export function useProviders() {
  const { org } = useSession();
  return useQuery({
    queryKey: wfKeys.providers(org.id),
    queryFn: () => api.get<{ providers: ProviderInfo[] }>('/api/agents/providers').then((r) => r.providers),
    staleTime: 60_000,
  });
}

export function useRuns(filter: RunsFilter = {}) {
  const { org } = useSession();
  return useQuery({
    queryKey: wfKeys.runs(org.id, filter),
    queryFn: () =>
      api
        .get<{ runs: RunView[] }>(`${BASE}/runs`, {
          query: { workflowId: filter.workflowId, taskId: filter.taskId, projectId: filter.projectId, status: filter.status, limit: filter.limit ?? 50 },
        })
        .then((r) => r.runs),
  });
}

export function usePendingApprovals() {
  const { org } = useSession();
  return useQuery({
    queryKey: wfKeys.approvals(org.id),
    queryFn: () => api.get<{ approvals: PendingApproval[] }>(`${BASE}/approvals/pending`).then((r) => r.approvals),
    refetchInterval: 60_000,
  });
}

export function useProjectTasks(projectId: Id | null) {
  return useQuery({
    queryKey: wfKeys.tasks(projectId ?? ''),
    queryFn: () => api.get<{ tasks: TaskOption[]; available: boolean }>(`${BASE}/tasks`, { query: { projectId } }),
    enabled: !!projectId,
  });
}

/** Merge a step update into a run detail (replace by id, append new attempts). */
export function mergeStep(detail: RunDetail, step: RunStep): RunDetail {
  const idx = detail.run.steps.findIndex((s) => s.id === step.id);
  const steps = idx >= 0 ? detail.run.steps.map((s, i) => (i === idx ? { ...s, ...step } : s)) : [...detail.run.steps, step];
  return { ...detail, run: { ...detail.run, steps } };
}

/** Merge a `workflow.run.updated` view into a run detail. */
export function mergeRunUpdate(prev: RunDetail, view: RunView): RunDetail {
  // PLQ-608 (D66): the org gets a status-only copy; it never blanks a participant's page
  if (view.restricted && !prev.restricted) {
    return { ...prev, run: { ...prev.run, status: view.status, finishedAt: view.finishedAt, updatedAt: view.updatedAt, deviceHold: view.deviceHold ?? null } };
  }
  // events carry the full step history; keep local steps when missing
  return { ...prev, run: { ...prev.run, ...view, steps: view.steps?.length ? view.steps : prev.run.steps } };
}

/** Live run detail: REST snapshot + WS topic `workflow.run:<id>` patches. */
export function useRunDetail(runId: Id) {
  const qc = useQueryClient();
  const key = wfKeys.run(runId);
  useWsTopic(`workflow.run:${runId}`);
  useWsEvent('workflow.step.updated', ({ runId: id, step }) => {
    if (id !== runId) return;
    qc.setQueryData<RunDetail>(key, (prev) => (prev ? mergeStep(prev, step as RunStep) : prev));
  });
  useWsEvent('workflow.run.updated', ({ run }) => {
    if (run.id !== runId) return;
    // the server emits its run view (workflowName, edgeStates, step meta); the event contract types the narrower WorkflowRun
    qc.setQueryData<RunDetail>(key, (prev) => (prev ? mergeRunUpdate(prev, run as RunView) : prev));
  });
  const refresh = (p: { runId: Id }) => {
    if (p.runId === runId) void qc.invalidateQueries({ queryKey: key });
  };
  useWsEvent('workflow.approval.requested', refresh);
  useWsEvent('workflow.approval.decided', refresh);
  useWsEvent('workflow.artifact.created', refresh);
  useWsEvent('workflow.review.requested', refresh);
  useWsEvent('workflow.review.decided', refresh);
  useWsEvent('workflow.gate.rules.changed', refresh);
  return useQuery({ queryKey: key, queryFn: () => api.get<RunDetail>(`${BASE}/runs/${runId}`) });
}

// ---- mutations -----------------------------------------------------------------------------

export function useCreateWorkflow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; description?: string; projectId?: Id | null; templateId?: string; graph?: WorkflowGraph }) =>
      api.post<{ workflow: WorkflowDetail['workflow'] }>(BASE, body).then((r) => r.workflow),
    onSuccess: () => void qc.invalidateQueries({ queryKey: wfKeys.all }),
  });
}

export function useSaveWorkflow(id: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { name?: string; description?: string; projectId?: Id | null; graph?: WorkflowGraph; note?: string }) =>
      api.put<{ workflow: WorkflowDetail['workflow']; issues: GraphIssue[] }>(`${BASE}/${id}`, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: wfKeys.detail(id) });
      void qc.invalidateQueries({ queryKey: ['workflows', 'list'] });
    },
  });
}

/** PLQ-561 (D57): the workflow's "Decide and report" default (`{ mode: 'ask' }` clears it); author or admin */
export function useSetWorkflowLongFlow(id: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (longFlow: LongFlowSettingsInput) => api.put<{ workflow: WorkflowDetail['workflow'] }>(`${BASE}/${id}/long-flow`, { longFlow }).then((r) => r.workflow),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: wfKeys.detail(id) });
      void qc.invalidateQueries({ queryKey: ['workflows', 'list'] });
    },
  });
}

/** PLQ-574 (D60, b2): "Where to run" for automatic starts (null = any online device of the author) */
export function useSetWorkflowRunWhere(id: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (runWhere: string | null) => api.put<{ workflow: WorkflowDetail['workflow'] }>(`${BASE}/${id}/run-where`, { runWhere }).then((r) => r.workflow),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: wfKeys.detail(id) });
      void qc.invalidateQueries({ queryKey: ['workflows', 'list'] });
    },
  });
}

/** PLQ-574 (D60, a1): "Try again" on a step blocked without the author's device */
export function useRetryRunnerHold(runId: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (nodeId: string) => api.post<RunDetail>(`${BASE}/runs/${runId}/steps/${encodeURIComponent(nodeId)}/retry-runner`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['workflows', 'run', runId] }),
  });
}

export function useDuplicateWorkflow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: Id) => api.post<{ workflow: WorkflowDetail['workflow'] }>(`${BASE}/${id}/duplicate`).then((r) => r.workflow),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['workflows', 'list'] }),
  });
}

export function useDeleteWorkflow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: Id) => api.delete<void>(`${BASE}/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['workflows', 'list'] }),
  });
}

export function validateGraph(graph: WorkflowGraph) {
  return api.post<{ issues: GraphIssue[] }>(`${BASE}/validate`, { graph }).then((r) => r.issues);
}

/**
 * PLQ-528: a workflow draft from a plain-language description. Answers a draft only (nothing is
 * saved); the editor saves it with the usual `POST /api/workflows`. Can take up to ~2 minutes, so
 * the caller passes an `AbortSignal` for "Cancel".
 */
export function requestWorkflowDraft(body: WorkflowDraftRequest, signal?: AbortSignal): Promise<WorkflowDraftResponse> {
  return api.post(`${BASE}/draft`, body, workflowDraftResponseSchema, signal ? { signal } : undefined);
}

export function useStartRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { workflowId: Id; projectId?: Id | null; taskId?: Id | null; context?: JsonObject; longFlow?: LongFlowSettingsInput }) =>
      api
        .post<{ run: RunView }>(`${BASE}/${input.workflowId}/runs`, {
          projectId: input.projectId ?? null,
          taskId: input.taskId ?? null,
          context: input.context ?? {},
          ...(input.longFlow ? { longFlow: input.longFlow } : {}),
        })
        .then((r) => r.run),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: wfKeys.runsAll });
      void qc.invalidateQueries({ queryKey: ['workflows', 'list'] });
    },
  });
}

function useRunAction<TBody>(runId: Id, path: (body: TBody) => string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: TBody) => api.post<RunDetail>(`${BASE}/runs/${runId}${path(body)}`, body),
    onSuccess: (detail) => {
      qc.setQueryData(wfKeys.run(runId), detail);
      void qc.invalidateQueries({ queryKey: wfKeys.runsAll });
      void qc.invalidateQueries({ queryKey: ['workflows', 'approvals'] });
    },
  });
}

export function useDecideGate(runId: Id) {
  return useRunAction<{ nodeId: string; decision: 'approve' | 'reject'; comment?: string; checkedCriteria?: string[] }>(runId, (b) => `/approvals/${encodeURIComponent(b.nodeId)}`);
}

/** v3: tick / untick a criterion of the gate's checklist. */
export function useSetGateCriterion(runId: Id) {
  return useRunAction<{ nodeId: string; itemId: string; checked: boolean }>(runId, (b) => `/approvals/${encodeURIComponent(b.nodeId)}/criteria`);
}

/** v3: re-evaluate the gate's rules card (fresh CI status). */
export function useRefreshGate(runId: Id) {
  return useRunAction<{ nodeId: string }>(runId, (b) => `/approvals/${encodeURIComponent(b.nodeId)}/rules/refresh`);
}

// ---- gate rule defaults (Settings → Gate rules) --------------------------------------

export function useGateRules() {
  const { org } = useSession();
  return useQuery({ queryKey: wfKeys.gateRules(org.id), queryFn: () => api.get<GateRulesResponse>(`${BASE}/gate-rules`) });
}

export function useSaveGateRules() {
  const qc = useQueryClient();
  const { org } = useSession();
  return useMutation({
    mutationFn: (input: { projectId: Id | null; rules: GateRuleSet }) =>
      api.put<{ rules: GateRulesRow }>(input.projectId ? `${BASE}/gate-rules/projects/${input.projectId}` : `${BASE}/gate-rules/org`, { rules: input.rules }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: wfKeys.gateRules(org.id) }),
  });
}

export function useDeleteProjectGateRules() {
  const qc = useQueryClient();
  const { org } = useSession();
  return useMutation({
    mutationFn: (projectId: Id) => api.delete<void>(`${BASE}/gate-rules/projects/${projectId}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: wfKeys.gateRules(org.id) }),
  });
}

export function useCompleteHumanTask(runId: Id) {
  return useRunAction<{ nodeId: string; comment?: string; failed?: boolean; output?: string }>(runId, (b) => `/steps/${encodeURIComponent(b.nodeId)}/complete`);
}

/** "Review manually": accept (Mark as done), retry (Retry) or reject a needs_review step. */
export function useReviewStep(runId: Id) {
  return useRunAction<{ nodeId: string; decision: 'accept' | 'retry' | 'reject'; comment?: string }>(runId, (b) => `/steps/${encodeURIComponent(b.nodeId)}/review`);
}

/** PLQ-561 (D57): a person chooses an option of a decision point that waits */
export function useChooseOption(runId: Id) {
  return useRunAction<{ nodeId: string; key: string; comment?: string }>(runId, (b) => `/steps/${encodeURIComponent(b.nodeId)}/choose`);
}

/** PLQ-541: "Skip this reviewer" on a multi-model review step that waits for a blocked reviewer */
export function useSkipReviewer(runId: Id) {
  return useRunAction<{ nodeId: string; index: number }>(runId, (b) => `/steps/${encodeURIComponent(b.nodeId)}/skip-reviewer`);
}

export function useCancelRun(runId: Id) {
  return useRunAction<{ reason?: string }>(runId, () => '/cancel');
}

export function useRetryRun(runId: Id) {
  return useRunAction<Record<string, never>>(runId, () => '/retry');
}

export function useAddArtifact(runId: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; title?: string; body: string }) => api.post(`${BASE}/runs/${runId}/artifacts`, body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: wfKeys.run(runId) }),
  });
}

/** Keep lists fresh from org-wide events (mounted once as the module Background). */
export function useWorkflowsRealtime(): void {
  const qc = useQueryClient();
  useWsEvent('workflow.run.updated', () => void qc.invalidateQueries({ queryKey: wfKeys.runsAll }));
  useWsEvent('workflow.definition.changed', () => void qc.invalidateQueries({ queryKey: ['workflows', 'list'] }));
  useWsEvent('workflow.approval.requested', () => void qc.invalidateQueries({ queryKey: ['workflows', 'approvals'] }));
  useWsEvent('workflow.approval.decided', () => void qc.invalidateQueries({ queryKey: ['workflows', 'approvals'] }));
  useWsEvent('workflow.gate.rules.changed', () => void qc.invalidateQueries({ queryKey: ['workflows', 'approvals'] }));
}
