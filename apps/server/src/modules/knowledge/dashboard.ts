import type { DashboardActivityItem, DashboardContributor, Id } from '@hive/contracts';
import { renderServerMessage, sm, type Queryable, type ServerMessage } from '../../sdk.ts';

const TYPE_LABEL: Record<string, ServerMessage> = {
  prd: sm('card.knowledge.prd'),
  adr: sm('card.knowledge.adr'),
  acceptance_criteria: sm('card.knowledge.acceptance_criteria'),
  note: sm('card.knowledge.note'),
  artifact: sm('card.knowledge.artifact'),
};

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
      const t = (m: ServerMessage) => renderServerMessage(q.locale ?? 'en', m);
      const activity: DashboardActivityItem[] = docs.map((d) => ({
        key: `doc:${d.id}:${d.version}`,
        kind: 'knowledge',
        title: t(sm(d.version > 1 ? 'card.knowledgeDocChanged' : 'card.knowledgeDoc', { type: t(TYPE_LABEL[d.type] ?? sm('card.knowledge.document')), title: d.title })),
        link: `/knowledge/doc/${d.id}`,
        at: d.updatedAt,
        status: 'info',
        projectId: d.projectId,
      }));
      return { activity };
    },
  };
}
