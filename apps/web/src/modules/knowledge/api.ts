import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  apiTokenCreatedSchema,
  apiTokensResponseSchema,
  codeFileResponseSchema,
  codeIndexOverviewSchema,
  codeRepoResponseSchema,
  codeSearchResultSchema,
  knowledgeDisabledGuidelinesResponseSchema,
  knowledgeDocDetailSchema,
  knowledgeDocResponseSchema,
  knowledgeDocsResponseSchema,
  knowledgeMcpInfoSchema,
  knowledgeMemoriesResponseSchema,
  knowledgeMemoryResponseSchema,
  knowledgeRulesOverviewSchema,
  knowledgeSearchResponseSchema,
  knowledgeSemanticInfoSchema,
  knowledgeSemanticStatusResponseSchema,
  knowledgeTagsResponseSchema,
  knowledgeTreeResponseSchema,
  knowledgeVersionsResponseSchema,
  type KnowledgeDocType,
  type KnowledgeSemanticInfo,
} from '@hive/contracts';
import { api, coreKeys, useSession } from '@/shell';
import type { CodeIndexOverview, CodeRepoInfo, DocFilters, ScopeInput, SearchMode, SemanticStatus } from './types';

const BASE = '/api/knowledge';

export const kKeys = {
  all: ['knowledge'] as const,
  org: (orgId: string) => ['knowledge', orgId] as const,
  docs: (orgId: string, f: DocFilters) => ['knowledge', orgId, 'docs', f] as const,
  search: (orgId: string, f: DocFilters) => ['knowledge', orgId, 'search', f] as const,
  tree: (orgId: string) => ['knowledge', orgId, 'tree'] as const,
  tags: (orgId: string) => ['knowledge', orgId, 'tags'] as const,
  doc: (id: string) => ['knowledge', 'doc', id] as const,
  versions: (id: string) => ['knowledge', 'doc', id, 'versions'] as const,
  memories: (orgId: string, q: string) => ['knowledge', orgId, 'memories', q] as const,
  rules: (orgId: string, projectId: string) => ['knowledge', orgId, 'rules', projectId] as const,
  mcp: ['knowledge', 'mcp-info'] as const,
  semantic: (orgId: string) => ['knowledge', orgId, 'semantic'] as const,
  code: (orgId: string) => ['knowledge', orgId, 'code'] as const,
  codeSearch: (orgId: string, f: CodeFilters) => ['knowledge', orgId, 'code', 'search', f] as const,
  codeFile: (orgId: string, projectId: string, repoId: string, path: string) => ['knowledge', orgId, 'code', 'file', projectId, repoId, path] as const,
};

export function useDocs(filters: DocFilters, enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: kKeys.docs(org.id, filters),
    queryFn: () =>
      api.get(`${BASE}/docs`, knowledgeDocsResponseSchema, {
        query: { scope: filters.scope, projectId: filters.projectId, type: filters.type, tag: filters.tag },
      }),
    select: (d) => d.docs,
    enabled,
    placeholderData: keepPreviousData,
  });
}

export function useSearch(filters: DocFilters & { limit?: number }, enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: kKeys.search(org.id, filters),
    queryFn: ({ signal }) =>
      api.get(`${BASE}/search`, knowledgeSearchResponseSchema, {
        signal,
        query: { q: filters.q ?? '', scopes: filters.scope, projectId: filters.projectId, types: filters.type, limit: filters.limit ?? 50, mode: filters.mode },
      }),
    enabled: enabled && !!filters.q?.trim(),
    placeholderData: keepPreviousData,
  });
}

export function useTree() {
  const { org } = useSession();
  return useQuery({ queryKey: kKeys.tree(org.id), queryFn: () => api.get(`${BASE}/tree`, knowledgeTreeResponseSchema), select: (d) => d.counts });
}

export function useTags() {
  const { org } = useSession();
  return useQuery({ queryKey: kKeys.tags(org.id), queryFn: () => api.get(`${BASE}/tags`, knowledgeTagsResponseSchema), select: (d) => d.tags });
}

export function useDoc(id: string | undefined) {
  return useQuery({ queryKey: kKeys.doc(id ?? ''), queryFn: () => api.get(`${BASE}/docs/${id}`, knowledgeDocDetailSchema), enabled: !!id });
}

export function useVersions(id: string, enabled = true) {
  return useQuery({
    queryKey: kKeys.versions(id),
    queryFn: () => api.get(`${BASE}/docs/${id}/versions`, knowledgeVersionsResponseSchema),
    select: (d) => d.versions,
    enabled,
  });
}

export interface SaveDocInput {
  id?: string;
  scope: ScopeInput;
  type: KnowledgeDocType;
  title: string;
  body: string;
  tags: string[];
  links: string[];
  expectedVersion?: number;
  message?: string;
}

export function useSaveDoc() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...input }: SaveDocInput) =>
      id ? (await api.patch(`${BASE}/docs/${id}`, input, knowledgeDocResponseSchema)).doc : (await api.post(`${BASE}/docs`, input, knowledgeDocResponseSchema)).doc,
    onSuccess: (doc) => {
      void qc.invalidateQueries({ queryKey: kKeys.all });
      void qc.invalidateQueries({ queryKey: kKeys.doc(doc.id) });
    },
  });
}

export function useDeleteDoc() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`${BASE}/docs/${id}`),
    onSuccess: (_r, id) => {
      qc.removeQueries({ queryKey: kKeys.doc(id) });
      void qc.invalidateQueries({ queryKey: kKeys.all });
    },
  });
}

export function useRestoreVersion(docId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (version: number) => api.post(`${BASE}/docs/${docId}/versions/${version}/restore`, {}, knowledgeDocResponseSchema),
    onSuccess: () => void qc.invalidateQueries({ queryKey: kKeys.all }),
  });
}

export function useMemories(q: string) {
  const { org } = useSession();
  return useQuery({
    queryKey: kKeys.memories(org.id, q),
    queryFn: ({ signal }) => api.get(`${BASE}/memories`, knowledgeMemoriesResponseSchema, { signal, query: { q: q || undefined } }),
    placeholderData: keepPreviousData,
  });
}

export function useMemoryMutations() {
  const qc = useQueryClient();
  const { org } = useSession();
  const invalidate = () => void qc.invalidateQueries({ queryKey: [...kKeys.org(org.id), 'memories'] });
  return {
    add: useMutation({
      mutationFn: (input: { content: string; tags: string[] }) => api.post(`${BASE}/memories`, input, knowledgeMemoryResponseSchema),
      onSuccess: invalidate,
    }),
    update: useMutation({
      mutationFn: ({ id, ...input }: { id: string; content: string; tags: string[] }) => api.patch(`${BASE}/memories/${id}`, input, knowledgeMemoryResponseSchema),
      onSuccess: invalidate,
    }),
    remove: useMutation({ mutationFn: (id: string) => api.delete(`${BASE}/memories/${id}`), onSuccess: invalidate }),
  };
}

export function useRules(projectId: string | null) {
  const { org } = useSession();
  return useQuery({
    queryKey: kKeys.rules(org.id, projectId ?? ''),
    queryFn: () => api.get(`${BASE}/projects/${projectId}/rules`, knowledgeRulesOverviewSchema),
    enabled: !!projectId,
  });
}

export function useSetDisabledGuidelines(projectId: string) {
  const qc = useQueryClient();
  const { org } = useSession();
  return useMutation({
    mutationFn: (ids: string[]) => api.put(`${BASE}/projects/${projectId}/rules/disabled`, { ids }, knowledgeDisabledGuidelinesResponseSchema),
    onSuccess: () => void qc.invalidateQueries({ queryKey: kKeys.rules(org.id, projectId) }),
  });
}

export type SemanticInfo = KnowledgeSemanticInfo;

export function useSemantic(enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: kKeys.semantic(org.id),
    queryFn: () => api.get(`${BASE}/semantic`, knowledgeSemanticInfoSchema),
    enabled,
    refetchInterval: (q) => {
      const s = q.state.data?.status;
      return s && s.available && s.enabled && (s.phase === 'loading' || s.phase === 'idle' || s.pending > 0) ? 5_000 : false;
    },
  });
}

export function useSemanticMutations() {
  const qc = useQueryClient();
  const { org } = useSession();
  const store = (status: SemanticStatus) => qc.setQueryData<SemanticInfo>(kKeys.semantic(org.id), (prev) => (prev ? { ...prev, status } : { status, canManage: true }));
  return {
    setEnabled: useMutation({
      mutationFn: (semanticEnabled: boolean) => api.put(`${BASE}/semantic/settings`, { semanticEnabled }, knowledgeSemanticStatusResponseSchema),
      onSuccess: (r) => {
        store(r.status);
        void qc.invalidateQueries({ queryKey: [...kKeys.org(org.id), 'search'] });
        void qc.invalidateQueries({ queryKey: [...kKeys.org(org.id), 'memories'] });
      },
    }),
    reindex: useMutation({
      mutationFn: () => api.post(`${BASE}/semantic/reindex`, {}, knowledgeSemanticStatusResponseSchema),
      onSuccess: (r) => store(r.status),
    }),
  };
}

export interface CodeFilters {
  q?: string | undefined;
  projectId?: string | undefined;
  repoId?: string | undefined;
  language?: string | undefined;
  mode?: SearchMode | undefined;
  limit?: number | undefined;
}

export function useCodeIndex(enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: kKeys.code(org.id),
    queryFn: () => api.get(`${BASE}/code`, codeIndexOverviewSchema),
    enabled,
    refetchInterval: (q) => (q.state.data?.repos.some((r) => r.status === 'queued' || r.status === 'syncing' || (r.enabled && q.state.data!.semantic && r.embedded < r.chunks)) ? 4_000 : false),
  });
}

export function useCodeSearch(filters: CodeFilters, enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: kKeys.codeSearch(org.id, filters),
    queryFn: ({ signal }) =>
      api.get(`${BASE}/code/search`, codeSearchResultSchema, {
        signal,
        query: { q: filters.q ?? '', projectId: filters.projectId, repoId: filters.repoId, language: filters.language, mode: filters.mode, limit: filters.limit ?? 30 },
      }),
    enabled: enabled && !!filters.q?.trim(),
    placeholderData: keepPreviousData,
  });
}

export function useCodeFile(projectId: string | null, path: string | null, repoId?: string | null) {
  const { org } = useSession();
  return useQuery({
    queryKey: kKeys.codeFile(org.id, projectId ?? '', repoId ?? '', path ?? ''),
    queryFn: () => api.get(`${BASE}/code/file`, codeFileResponseSchema, { query: { projectId: projectId!, repoId: repoId ?? undefined, path: path! } }),
    select: (d) => d.file,
    enabled: !!projectId && !!path,
  });
}

export const codeRepoKey = (r: Pick<CodeRepoInfo, 'repoId' | 'projectId'>): string => r.repoId ?? r.projectId;

export function withCodeRepo(prev: CodeIndexOverview | undefined, repo: CodeRepoInfo): CodeIndexOverview | undefined {
  return prev ? { ...prev, repos: prev.repos.map((r) => (codeRepoKey(r) === codeRepoKey(repo) ? repo : r)) } : prev;
}

const codeRepoPath = (r: Pick<CodeRepoInfo, 'repoId' | 'projectId'>) => (r.repoId ? `${BASE}/code/repos/${r.repoId}` : `${BASE}/code/${r.projectId}`);

export function useCodeMutations() {
  const qc = useQueryClient();
  const { org } = useSession();
  const store = (repo: CodeRepoInfo) => qc.setQueryData<CodeIndexOverview>(kKeys.code(org.id), (prev) => withCodeRepo(prev, repo));
  return {
    setEnabled: useMutation({
      mutationFn: ({ repo, enabled }: { repo: Pick<CodeRepoInfo, 'repoId' | 'projectId'>; enabled: boolean }) => api.put(codeRepoPath(repo), { enabled }, codeRepoResponseSchema),
      onSuccess: (r) => {
        store(r.repo);
        void qc.invalidateQueries({ queryKey: [...kKeys.code(org.id), 'search'] });
      },
    }),
    sync: useMutation({
      mutationFn: (repo: Pick<CodeRepoInfo, 'repoId' | 'projectId'>) => api.post(`${codeRepoPath(repo)}/sync`, {}, codeRepoResponseSchema),
      onSuccess: (r) => store({ ...r.repo, status: 'queued' }),
    }),
  };
}

export function useMcpInfo() {
  return useQuery({ queryKey: kKeys.mcp, queryFn: () => api.get(`${BASE}/mcp-info`, knowledgeMcpInfoSchema), staleTime: 5 * 60_000 });
}

export function useApiTokens() {
  return useQuery({ queryKey: coreKeys.tokens, queryFn: () => api.get('/api/me/tokens', apiTokensResponseSchema), select: (d) => d.tokens });
}

export function useTokenMutations() {
  const qc = useQueryClient();
  const invalidate = () => void qc.invalidateQueries({ queryKey: coreKeys.tokens });
  return {
    create: useMutation({ mutationFn: (name: string) => api.post('/api/me/tokens', { name }, apiTokenCreatedSchema), onSuccess: invalidate }),
    revoke: useMutation({ mutationFn: (id: string) => api.delete(`/api/me/tokens/${id}`), onSuccess: invalidate }),
  };
}
