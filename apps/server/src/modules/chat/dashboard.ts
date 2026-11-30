import type { DashboardContributor, DashboardDecision, Id } from '@hive/contracts';
import { renderServerMessage, sm, type Queryable, type ServerMessage } from '../../sdk.ts';

/**
 * Dashboard contribution of the chat module (PLAN §14): mentions of the person and direct
 * messages from people that the person has not answered yet (last 7 days).
 */
export function chatDashboard(db: Queryable): DashboardContributor {
  return {
    id: 'chat',
    async collect(q) {
      const rows = await db.unsafe<
        { id: Id; channelId: Id; threadId: Id | null; body: string; createdAt: string; kind: string; channelName: string; authorName: string | null; projectId: Id | null; mention: boolean }[]
      >(
        `SELECT m.id, m.channel_id, m.thread_id, left(m.body, 300) AS body, m.created_at, c.kind, c.name AS channel_name, u.name AS author_name, c.project_id,
                (m.mentions @> jsonb_build_array(jsonb_build_object('kind', 'user', 'id', $2::text))
                 AND NOT m.mentions @> jsonb_build_array(jsonb_build_object('kind', 'user', 'id', $2::text, 'auto', true))) AS mention
         FROM chat_messages m
         JOIN chat_channels c ON c.id = m.channel_id
         JOIN chat_channel_members cm ON cm.channel_id = c.id AND cm.member_kind = 'user' AND cm.member_id = $2
         LEFT JOIN users u ON u.id = m.author_id
         WHERE m.org_id = $1 AND m.deleted_at IS NULL AND m.created_at > now() - interval '7 days' AND c.archived_at IS NULL
           AND m.author_kind = 'user' AND m.author_id <> $2
           -- PLQ-432: a decision card is listed as a choice (chatChoicesDashboard), not as a message
           AND NOT (m.metadata ? 'decisionId')
           AND ($3::uuid IS NULL OR c.project_id IS NULL OR c.project_id = $3)
           AND (m.mentions @> jsonb_build_array(jsonb_build_object('kind', 'user', 'id', $2::text)) OR c.kind IN ('dm', 'group_dm'))
           -- v3: attribution mentions of workflows / automations are not mentions
           AND NOT (c.kind NOT IN ('dm', 'group_dm') AND m.mentions @> jsonb_build_array(jsonb_build_object('kind', 'user', 'id', $2::text, 'auto', true)))
           -- nothing from me afterwards in the same conversation (thread or channel)
           AND NOT EXISTS (
             SELECT 1 FROM chat_messages r
             WHERE r.channel_id = m.channel_id AND r.author_kind = 'user' AND r.author_id = $2 AND r.created_at > m.created_at
               AND coalesce(r.thread_id, r.id) = coalesce(m.thread_id, CASE WHEN c.kind IN ('dm', 'group_dm') THEN coalesce(r.thread_id, r.id) ELSE m.id END)
           )
         ORDER BY m.created_at DESC LIMIT 60`,
        [q.orgId, q.userId, q.projectId] as never[],
      );
      // one entry per DM conversation (its latest message), every mention separately
      const seenDm = new Set<Id>();
      // PLQ-490 (D42): in the viewer's language
      const t = (m: ServerMessage) => renderServerMessage(q.locale ?? 'en', m);
      const decisions: DashboardDecision[] = [];
      for (const r of rows) {
        const dm = r.kind === 'dm' || r.kind === 'group_dm';
        if (dm && !r.mention) {
          if (seenDm.has(r.channelId)) continue;
          seenDm.add(r.channelId);
        }
        decisions.push({
          key: `${r.mention ? 'mention' : 'dm'}:${r.id}`,
          kind: r.mention ? 'mention' : 'dm',
          title: t(
            r.mention
              ? dm
                ? sm('card.mentionedYou', { name: r.authorName ?? t(sm('card.someone')) })
                : sm('card.mentionedYouIn', { name: r.authorName ?? t(sm('card.someone')), channel: r.channelName })
              : sm('card.messageFrom', { name: r.authorName ?? t(sm('card.someone')) }),
          ),
          detail: r.body,
          link: `/chat/${r.channelId}?message=${r.threadId ?? r.id}`,
          createdAt: r.createdAt,
          projectId: r.projectId,
          ref: { channelId: r.channelId, messageId: r.id, ...(r.threadId ? { threadId: r.threadId } : {}) },
          ...(r.authorName ? { from: r.authorName } : {}),
        });
        if (decisions.length >= 25) break;
      }
      return { decisions };
    },
  };
}
