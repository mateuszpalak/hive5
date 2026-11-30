import type { DashboardActivityItem, DashboardContributor, Id } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';

const TYPE_LABEL: Record<string, string> = { prd: 'Requirement (PRD)', adr: 'Decision (ADR)', acceptance_criteria: 'Acceptance criteria', note: 'Note', artifact: 'Artifact' };

/** Dashboard contribution of the knowledge module (PLAN §14): new / changed decisions, PRDs and artifacts (org + project scope). */
export function knowledgeDashboard(db: Queryable): DashboardContributor {
  return {
    id: 'knowledge',
    async collect(q) {
      const docs = await db<{ id: Id; type: string; title: string; version: number; updatedAt: string; projectId: Id | null }[]>`
        SELECT id, type, title, version, updated_at, project_id FROM knowledge_docs
        WHERE org_id = ${q.orgId} AND scope_kind IN ('org', 'project') AND type IN ('prd', 'adr', 'acceptance_criteria', 'artifact', 'note')
          AND source = 'hive' AND updated_at > now() - interval '7 days'
          ${q.projectId ? db`AND project_id = ${q.projectId}` : db``}
        ORDER BY updated_at DESC LIMIT 15`;
      const activity: DashboardActivityItem[] = docs.map((d) => ({
        key: `doc:${d.id}:${d.version}`,
        kind: 'knowledge',
        title: `${TYPE_LABEL[d.type] ?? 'Document'}${d.version > 1 ? ' (change)' : ''}: ${d.title}`,
        link: `/knowledge/doc/${d.id}`,
        at: d.updatedAt,
        status: 'info',
        projectId: d.projectId,
      }));
      return { activity };
    },
  };
}
