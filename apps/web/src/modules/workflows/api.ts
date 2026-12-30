import { type MutationMeta, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import './types';
import {
  workflowCatalogSchema,
  workflowDetailSchema,
  workflowDraftResponseSchema,
  workflowGateRulesResponseSchema,
  workflowGateRulesRowResponseSchema,
  workflowIssuesResponseSchema,
  workflowListResponseSchema,
  workflowPendingApprovalsResponseSchema,
  workflowProjectTasksResponseSchema,
  providersResponseSchema,
  workflowResponseSchema,
  workflowRunDetailSchema,
  workflowRunResponseSchema,
  workflowRunsResponseSchema,
  workflowSaveResponseSchema,
  workflowTemplatesResponseSchema,
  type GateRuleSet,
  type Id,
  type JsonObject,
  type LongFlowSettingsInput,
  type WorkflowDraftRequest,
  type WorkflowDraftResponse,
  type WorkflowGraph,
} from '@hive/contracts';
import { api, useSession, useWsEvent, useWsTopic } from '@/shell';
import type { RunDetail, RunStep, RunView } from './types';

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
  results: (orgId: Id, filter: object) => ['workflows', 'results', orgId, filter] as const,
  approvals: (orgId: Id) => ['workflows', 'approvals', orgId] as const,
  taskStages: (projectId: Id) => ['workflows', 'task-stages', projectId] as const,
  taskProgress: (taskId: Id) => ['workflows', 'task-progress', taskId] as const,
  tasks: (projectId: Id) => ['workflows', 'tasks', projectId] as const,
  gateRules: (orgId: Id) => ['workflows', 'gate-rules', orgId] as const,
};

export interface RunsFilter {
  workflowId?: Id;
  projectId?: Id | 'none';
  taskId?: Id;
  status?: string;
  limit?: number;
}

export function useWorkflows() {
  const { org } = useSession();
  return useQuery({
    queryKey: wfKeys.list(org.id),
    queryFn: () => api.get(BASE, workflowListResponseSchema).then((r) => r.workflows),
  });
}

export function useWorkflow(id: Id) {
  return useQuery({ queryKey: wfKeys.detail(id), queryFn: () => api.get(`${BASE}/${id}`, workflowDetailSchema) });
}

export function useTemplates() {
  return useQuery({ queryKey: wfKeys.templates, queryFn: () => api.get(`${BASE}/templates`, workflowTemplatesResponseSchema).then((r) => r.templates), staleTime: Infinity });
}

export function useCatalog() {
  const { org } = useSession();
  return useQuery({ queryKey: wfKeys.catalog(org.id), queryFn: () => api.get(`${BASE}/catalog`, workflowCatalogSchema), staleTime: 60_000 });
}

export function useProviders() {
  const { org } = useSession();
  return useQuery({
    queryKey: wfKeys.providers(org.id),
    queryFn: () => api.get('/api/agents/providers', providersResponseSchema).then((r) => r.providers),
    staleTime: 60_000,
  });
}

export function useRuns(filter: RunsFilter = {}) {
  const { org } = useSession();
  return useQuery({
    queryKey: wfKeys.runs(org.id, filter),
    queryFn: () =>
      api
        .get(`${BASE}/runs`, workflowRunsResponseSchema, {
          query: { workflowId: filter.workflowId, taskId: filter.taskId, projectId: filter.projectId, status: filter.status, limit: filter.limit ?? 50 },
        })
        .then((r) => r.runs),
  });
}

export function usePendingApprovals() {
  const { org } = useSession();
  return useQuery({
    queryKey: wfKeys.approvals(org.id),
    queryFn: () => api.get(`${BASE}/approvals/pending`, workflowPendingApprovalsResponseSchema).then((r) => r.approvals),
    refetchInterval: 60_000,
  });
}

export function useProjectTasks(projectId: Id | null) {
  return useQuery({
    queryKey: wfKeys.tasks(projectId ?? ''),
    queryFn: () => api.get(`${BASE}/tasks`, workflowProjectTasksResponseSchema, { query: { projectId } }),
    enabled: !!projectId,
  });
}

export function mergeStep(detail: RunDetail, step: RunStep): RunDetail {
  const idx = detail.run.steps.findIndex((s) => s.id === step.id);
  const steps = idx >= 0 ? detail.run.steps.map((s, i) => (i === idx ? { ...s, ...step } : s)) : [...detail.run.steps, step];
  return { ...detail, run: { ...detail.run, steps } };
}

export function mergeRunUpdate(prev: RunDetail, view: RunView): RunDetail {
  if (view.restricted && !prev.restricted) {
    return { ...prev, run: { ...prev.run, status: view.status, finishedAt: view.finishedAt, updatedAt: view.updatedAt, deviceHold: view.deviceHold ?? null } };
  }
  return { ...prev, run: { ...prev.run, ...view, steps: view.steps?.length ? view.steps : prev.run.steps } };
}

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
  return useQuery({ queryKey: key, queryFn: () => api.get(`${BASE}/runs/${runId}`, workflowRunDetailSchema) });
}

export function useCreateWorkflow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; description?: string; projectId?: Id | null; templateId?: string; graph?: WorkflowGraph }) =>
      api.post(BASE, body, workflowResponseSchema).then((r) => r.workflow),
    onSuccess: () => void qc.invalidateQueries({ queryKey: wfKeys.all }),
  });
}

export function useSaveWorkflow(id: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { name?: string; description?: string; projectId?: Id | null; graph?: WorkflowGraph; note?: string }) => api.put(`${BASE}/${id}`, body, workflowSaveResponseSchema),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: wfKeys.detail(id) });
      void qc.invalidateQueries({ queryKey: ['workflows', 'list'] });
    },
  });
}

export function useSetWorkflowLongFlow(id: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (longFlow: LongFlowSettingsInput) => api.put(`${BASE}/${id}/long-flow`, { longFlow }, workflowResponseSchema).then((r) => r.workflow),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: wfKeys.detail(id) });
      void qc.invalidateQueries({ queryKey: ['workflows', 'list'] });
    },
  });
}

export function useSetWorkflowRunWhere(id: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (runWhere: string | null) => api.put(`${BASE}/${id}/run-where`, { runWhere }, workflowResponseSchema).then((r) => r.workflow),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: wfKeys.detail(id) });
      void qc.invalidateQueries({ queryKey: ['workflows', 'list'] });
    },
  });
}

export function useRetryRunnerHold(runId: Id) {
  const qc = useQueryClient();
  return useMutation({
    meta: { answersADecision: true },
    mutationFn: (nodeId: string) => api.post(`${BASE}/runs/${runId}/steps/${encodeURIComponent(nodeId)}/retry-runner`, {}, workflowRunDetailSchema),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['workflows', 'run', runId] }),
  });
}

export function useRetryPayerBlocked(runId: Id) {
  return useRunAction<{ nodeId: string }>(runId, (b) => `/steps/${encodeURIComponent(b.nodeId)}/retry-payer`, { answersADecision: true });
}

export function useDuplicateWorkflow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: Id) => api.post(`${BASE}/${id}/duplicate`, {}, workflowResponseSchema).then((r) => r.workflow),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['workflows', 'list'] }),
  });
}

export function useDeleteWorkflow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: Id) => api.delete(`${BASE}/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['workflows', 'list'] }),
  });
}

export function validateGraph(graph: WorkflowGraph) {
  return api.post(`${BASE}/validate`, { graph }, workflowIssuesResponseSchema).then((r) => r.issues);
}

export function requestWorkflowDraft(body: WorkflowDraftRequest, signal?: AbortSignal): Promise<WorkflowDraftResponse> {
  return api.post(`${BASE}/draft`, body, workflowDraftResponseSchema, signal ? { signal } : undefined);
}

export function useStartRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { workflowId: Id; projectId?: Id | null; taskId?: Id | null; context?: JsonObject; longFlow?: LongFlowSettingsInput }) =>
      api
        .post(
          `${BASE}/${input.workflowId}/runs`,
          {
            projectId: input.projectId ?? null,
            taskId: input.taskId ?? null,
            context: input.context ?? {},
            ...(input.longFlow ? { longFlow: input.longFlow } : {}),
          },
          workflowRunResponseSchema,
        )
        .then((r) => r.run),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: wfKeys.runsAll });
      void qc.invalidateQueries({ queryKey: ['workflows', 'list'] });
    },
  });
}

function useRunAction<TBody>(runId: Id, path: (body: TBody) => string, meta: MutationMeta = {}) {
  const qc = useQueryClient();
  return useMutation({
    meta,
    mutationFn: (body: TBody) => api.post(`${BASE}/runs/${runId}${path(body)}`, body, workflowRunDetailSchema),
    onSuccess: (detail) => {
      qc.setQueryData(wfKeys.run(runId), detail);
      void qc.invalidateQueries({ queryKey: wfKeys.runsAll });
      void qc.invalidateQueries({ queryKey: ['workflows', 'approvals'] });
    },
  });
}

export function useDecideGate(runId: Id) {
  return useRunAction<{ nodeId: string; decision: 'approve' | 'reject'; comment?: string; checkedCriteria?: string[] }>(runId, (b) => `/approvals/${encodeURIComponent(b.nodeId)}`, {
    answersADecision: true,
  });
}

export function useSetGateCriterion(runId: Id) {
  return useRunAction<{ nodeId: string; itemId: string; checked: boolean }>(runId, (b) => `/approvals/${encodeURIComponent(b.nodeId)}/criteria`);
}

export function useRefreshGate(runId: Id) {
  return useRunAction<{ nodeId: string }>(runId, (b) => `/approvals/${encodeURIComponent(b.nodeId)}/rules/refresh`);
}

export function useGateRules() {
  const { org } = useSession();
  return useQuery({ queryKey: wfKeys.gateRules(org.id), queryFn: () => api.get(`${BASE}/gate-rules`, workflowGateRulesResponseSchema) });
}

export function useSaveGateRules() {
  const qc = useQueryClient();
  const { org } = useSession();
  return useMutation({
    mutationFn: (input: { projectId: Id | null; rules: GateRuleSet }) =>
      api.put(input.projectId ? `${BASE}/gate-rules/projects/${input.projectId}` : `${BASE}/gate-rules/org`, { rules: input.rules }, workflowGateRulesRowResponseSchema),
    onSuccess: () => void qc.invalidateQueries({ queryKey: wfKeys.gateRules(org.id) }),
  });
}

export function useDeleteProjectGateRules() {
  const qc = useQueryClient();
  const { org } = useSession();
  return useMutation({
    mutationFn: (projectId: Id) => api.delete(`${BASE}/gate-rules/projects/${projectId}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: wfKeys.gateRules(org.id) }),
  });
}

export function useCompleteHumanTask(runId: Id) {
  return useRunAction<{ nodeId: string; comment?: string; failed?: boolean; output?: string }>(runId, (b) => `/steps/${encodeURIComponent(b.nodeId)}/complete`, { answersADecision: true });
}

export function useReviewStep(runId: Id) {
  return useRunAction<{ nodeId: string; decision: 'accept' | 'retry' | 'reject'; comment?: string }>(runId, (b) => `/steps/${encodeURIComponent(b.nodeId)}/review`, { answersADecision: true });
}

export function useChooseOption(runId: Id) {
  return useRunAction<{ nodeId: string; key: string; comment?: string }>(runId, (b) => `/steps/${encodeURIComponent(b.nodeId)}/choose`);
}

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

export function useWorkflowsRealtime(): void {
  const qc = useQueryClient();
  useWsEvent('workflow.run.updated', () => void qc.invalidateQueries({ queryKey: wfKeys.runsAll }));
  useWsEvent('workflow.definition.changed', () => void qc.invalidateQueries({ queryKey: ['workflows', 'list'] }));
  useWsEvent('workflow.approval.requested', () => void qc.invalidateQueries({ queryKey: ['workflows', 'approvals'] }));
  useWsEvent('workflow.approval.decided', () => void qc.invalidateQueries({ queryKey: ['workflows', 'approvals'] }));
  useWsEvent('workflow.gate.rules.changed', () => void qc.invalidateQueries({ queryKey: ['workflows', 'approvals'] }));
}
