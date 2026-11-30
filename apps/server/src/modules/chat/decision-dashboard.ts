import type { DashboardContributor, DashboardDecision, Id, JsonObject } from '@hive/contracts';
import { messageChoices } from '@hive/contracts';
import { renderServerMessage, sm, type Queryable } from '../../sdk.ts';
import { messageLink, waitingAddressee, type Chat } from './service.ts';

/**
 * PLQ-432: open choice cards (`ask_choices`) and decision requests (`request_decision`, `hive ask`)
 * addressed to the person, as dashboard decisions of kind `choice` (Dashboard "Needs a decision",
 * Inbox). The web answers them in place with the same card (`dashboard.decision` slot).
 */

const LIMIT = 25;

interface Row {
  id: Id;
  channelId: Id;
  threadId: Id | null;
  conversationId: Id | null;
  authorKind: 'agent' | 'user';
  authorId: Id;
  metadata: JsonObject;
  createdAt: string;
  channelKind: string;
  channelName: string;
  projectId: Id | null;
}

export function chatChoicesDashboard(db: Queryable, chat: Pick<Chat, 'nameResolver'>): DashboardContributor {
  return {
    id: 'chat.choices',
    async collect(q) {
      const rows = await db.unsafe<Row[]>(
        `SELECT m.id, m.channel_id, m.thread_id, m.conversation_id, m.author_kind, m.author_id, m.metadata, m.created_at,
                c.kind AS channel_kind, c.name AS channel_name, c.project_id
         FROM chat_messages m
         JOIN chat_channels c ON c.id = m.channel_id
         WHERE m.org_id = $1 AND m.deleted_at IS NULL AND c.archived_at IS NULL
           AND m.created_at > now() - interval '7 days'
           AND m.metadata->'choices'->>'addressedTo' = $2::text
           AND NOT (m.metadata->'choices' ? 'answer')
           AND ($3::uuid IS NULL OR c.project_id IS NULL OR c.project_id = $3)
           AND (c.kind = 'public' OR EXISTS (
             SELECT 1 FROM chat_channel_members cm WHERE cm.channel_id = c.id AND cm.member_kind = 'user' AND cm.member_id = $2::uuid))
         ORDER BY m.created_at DESC LIMIT 100`,
        [q.orgId, q.userId, q.projectId] as never[],
      );
      const open = rows.filter((r) => waitingAddressee({ author: { kind: r.authorKind, id: r.authorId }, metadata: r.metadata }) === q.userId).slice(0, LIMIT);
      const name = await chat.nameResolver(
        q.orgId,
        open.map((r) => ({ kind: r.authorKind, id: r.authorId })),
      );
      const decisions: DashboardDecision[] = [];
      for (const r of open) {
        const choices = messageChoices(r.metadata)!;
        const from = name({ kind: r.authorKind, id: r.authorId });
        const dm = r.channelKind === 'dm' || r.channelKind === 'group_dm';
        decisions.push({
          key: `choice:${r.id}`,
          kind: 'choice',
          title: renderServerMessage(q.locale ?? 'en', dm ? sm('notify.waitingDecision', { name: from }) : sm('notify.waitingDecisionIn', { name: from, channel: r.channelName })),
          detail: choices.question,
          link: messageLink({ id: r.id, channelId: r.channelId, threadId: r.threadId, conversationId: r.conversationId }),
          createdAt: r.createdAt,
          projectId: r.projectId,
          ref: { channelId: r.channelId, messageId: r.id, ...(choices.decision ? { decisionId: choices.decision.id } : {}) },
          from,
        });
      }
      return { decisions };
    },
  };
}
