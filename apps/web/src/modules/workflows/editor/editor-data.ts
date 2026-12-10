import type { WorkflowDraftResponse } from '@hive/contracts';
import type { DraftSession } from '../draft';
import type { DraftView } from '../DraftPanel';
import type { Catalog, WorkflowDetail } from '../types';

export type Selection = { type: 'node' | 'edge'; id: string } | null;

export function draftDetail(session: DraftSession): WorkflowDetail {
  const def = session.response.definition;
  return {
    workflow: {
      id: '',
      orgId: '',
      projectId: def.projectId ?? session.projectId,
      slug: '',
      name: def.name,
      description: def.description,
      version: 0,
      graph: def.graph,
      source: 'custom',
      createdBy: null,
      createdAt: '',
      updatedAt: '',
      sourceRef: null,
      archivedAt: null,
    },
    versions: [],
    issues: session.response.issues,
  };
}

export function draftView(response: WorkflowDraftResponse, gateChanges: DraftView['gateChanges']): DraftView {
  return { summary: response.summary, assumptions: response.assumptions, unknowns: response.unknowns, trigger: response.trigger, gateChanges };
}

export function agentNames(catalog: Catalog | undefined): Map<string, string> {
  const m = new Map<string, string>();
  for (const a of catalog?.agents ?? []) {
    m.set(a.id, a.name);
    m.set(a.slug, a.name);
  }
  for (const r of catalog?.remoteAgents ?? []) {
    m.set(`a2a:${r.slug}`, r.name);
    m.set(`a2a:${r.id}`, r.name);
  }
  return m;
}
