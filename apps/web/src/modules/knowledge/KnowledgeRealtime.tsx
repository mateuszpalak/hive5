import { useQueryClient } from '@tanstack/react-query';
import { useWsEvent } from '@/shell';
import { kKeys, type SemanticInfo } from './api';
import type { CodeIndexOverview } from './types';
import './types';

/** Keeps knowledge queries fresh when docs / memories / rules change (other users, agents, MCP). */
export function KnowledgeRealtime() {
  const qc = useQueryClient();
  useWsEvent('knowledge.doc.changed', ({ doc, change }) => {
    if (change === 'deleted') qc.removeQueries({ queryKey: kKeys.doc(doc.id) });
    void qc.invalidateQueries({ queryKey: kKeys.all });
  });
  useWsEvent('knowledge.memory.changed', ({ memory }) => void qc.invalidateQueries({ queryKey: [...kKeys.org(memory.orgId), 'memories'] }));
  useWsEvent('knowledge.embeddings.status', ({ orgId, status }) =>
    qc.setQueryData<SemanticInfo>(kKeys.semantic(orgId), (prev) => (prev ? { ...prev, status: { ...prev.status, ...status } } : prev)),
  );
  useWsEvent('knowledge.code.status', ({ orgId, repo }) => {
    qc.setQueryData<CodeIndexOverview>(kKeys.code(orgId), (prev) => (prev ? { ...prev, repos: prev.repos.map((r) => (r.projectId === repo.projectId ? repo : r)) } : prev));
    if (repo.status === 'ready' || repo.status === 'off') void qc.invalidateQueries({ queryKey: [...kKeys.code(orgId), 'search'] });
  });
  useWsEvent('knowledge.rules.changed', ({ orgId }) => void qc.invalidateQueries({ queryKey: [...kKeys.org(orgId), 'rules'] }));
  return null;
}
