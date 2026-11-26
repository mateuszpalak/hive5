import { useQueryClient } from '@tanstack/react-query';
import { useWsEvent } from '@/shell';
import { kKeys } from './api';
import './types';

/** Keeps knowledge queries fresh when docs / memories / rules change (other users, agents, MCP). */
export function KnowledgeRealtime() {
  const qc = useQueryClient();
  useWsEvent('knowledge.doc.changed', ({ doc, change }) => {
    if (change === 'deleted') qc.removeQueries({ queryKey: kKeys.doc(doc.id) });
    void qc.invalidateQueries({ queryKey: kKeys.all });
  });
  useWsEvent('knowledge.memory.changed', ({ memory }) => void qc.invalidateQueries({ queryKey: [...kKeys.org(memory.orgId), 'memories'] }));
  useWsEvent('knowledge.rules.changed', ({ orgId }) => void qc.invalidateQueries({ queryKey: [...kKeys.org(orgId), 'rules'] }));
  return null;
}
