import { INBOX_KIND_TAGS, inboxConversationId, type DashboardContributor, type Id, type InboxContributor, type InboxItem, type InboxQuery, type Reminder, type ServerMessage } from '@hive/contracts';
import { renderServerMessage, sm, type Queryable } from '../../sdk.ts';
import { aggregate } from './aggregate.ts';
import { decisionToItem, messageLink, reminderToItem } from './inbox.ts';
import type { InboxRepo } from './inbox-repo.ts';
import type { RemindersServiceShim } from './shims.ts';
import { messageBody, plainText } from './text.ts';

/**
 * Built-in inbox sources of the dashboard module. Each is an ordinary `InboxContributor`; a module
 * that registers a contributor with the same id through the `inbox` service replaces the built-in
 * one (e.g. chat providing its own `chat-threads`).
 */
export const BUILTIN_SOURCE_IDS = ['decisions', 'chat-threads', 'agent-activity', 'drafts', 'reminders'] as const;

export { plainText } from './text.ts';

async function dmChannelIds(db: Queryable, ids: Id[]): Promise<Set<Id>> {
  if (ids.length === 0) return new Set();
  const rows = await db<{ id: Id }[]>`SELECT id FROM chat_channels WHERE id = ANY(${ids}::uuid[]) AND kind IN ('dm', 'group_dm')`;
  return new Set(rows.map((r) => r.id));
}

/**
 * Everything the dashboard contributors report as waiting for the person (gates, tool approvals,
 * handoffs, human tasks, unanswered mentions and DMs); the same data as "Needs your decision".
 */
export function decisionsSource(db: Queryable, contributors: () => DashboardContributor[], onError: (id: string, err: unknown) => void): InboxContributor {
  return {
    id: 'decisions',
    async collect(q) {
      const merged = await aggregate(
        contributors(),
        {
          orgId: q.orgId,
          userId: q.userId,
          role: q.role,
          projectId: q.projectId,
          ...(q.locale ? { locale: q.locale } : {}),
        },
        onError,
      );
      const all = contributors().length;
      if (all > 0 && merged.unavailable.length === all) throw new Error(`dashboard contributors unavailable: ${merged.unavailable.join(', ')}`);
      const chatIds = [...new Set(merged.decisions.filter((d) => d.kind === 'mention' && d.ref['channelId']).map((d) => d.ref['channelId']!))];
      const dms = await dmChannelIds(db, chatIds).catch(() => new Set<Id>());
      return merged.decisions.map((d) => decisionToItem(d, dms));
    },
  };
}

/**
 * Threads the person took part in (started or replied) with replies from someone else in the last
 * 14 days. Unread when the latest foreign reply is newer than the person's own latest message.
 */
export function threadsSource(db: Queryable): InboxContributor {
  return {
    id: 'chat-threads',
    async collect(q) {
      const rows = await db<
        {
          rootId: Id;
          channelId: Id;
          channelName: string;
          channelKind: string;
          projectId: Id | null;
          rootBody: string;
          lastId: Id;
          lastBody: string;
          lastAt: string;
          lastAuthorKind: 'user' | 'agent' | 'system';
          lastAuthorId: Id | null;
          lastAuthorName: string | null;
          lastMetadata: unknown;
          myLastAt: string | null;
          newReplies: number;
        }[]
      >`
        WITH mine AS (
          SELECT coalesce(m.thread_id, m.id) AS root_id, max(m.created_at) AS my_last_at
          FROM chat_messages m
          WHERE m.org_id = ${q.orgId} AND m.author_kind = 'user' AND m.author_id = ${q.userId} AND m.deleted_at IS NULL
            AND (m.thread_id IS NOT NULL OR m.reply_count > 0)
            AND m.created_at > now() - interval '60 days'
          GROUP BY 1
        )
        SELECT root.id AS root_id, root.channel_id, c.name AS channel_name, c.kind AS channel_kind, c.project_id,
               left(root.body, 400) AS root_body, last.id AS last_id, left(last.body, 400) AS last_body, last.created_at AS last_at,
               last.author_kind AS last_author_kind, last.author_id AS last_author_id, last.metadata AS last_metadata,
               coalesce(u.name, a.name) AS last_author_name, mine.my_last_at,
               (SELECT count(*)::int FROM chat_messages r
                 WHERE r.thread_id = root.id AND r.deleted_at IS NULL AND r.created_at > mine.my_last_at
                   AND NOT (r.author_kind = 'user' AND r.author_id = ${q.userId})) AS new_replies
        FROM mine
        JOIN chat_messages root ON root.id = mine.root_id AND root.thread_id IS NULL
        JOIN chat_channels c ON c.id = root.channel_id AND c.archived_at IS NULL
        JOIN LATERAL (
          SELECT r.id, r.body, r.created_at, r.author_kind, r.author_id, r.metadata FROM chat_messages r
          WHERE r.thread_id = root.id AND r.deleted_at IS NULL AND NOT (r.author_kind = 'user' AND r.author_id = ${q.userId})
          ORDER BY r.created_at DESC LIMIT 1
        ) last ON true
        LEFT JOIN users u ON last.author_kind = 'user' AND u.id = last.author_id
        LEFT JOIN agents a ON last.author_kind = 'agent' AND a.id = last.author_id
        WHERE last.created_at > now() - interval '14 days'
          AND (c.kind = 'public' OR EXISTS (
            SELECT 1 FROM chat_channel_members cm WHERE cm.channel_id = c.id AND cm.member_kind = 'user' AND cm.member_id = ${q.userId}))
          ${q.projectId ? db`AND (c.project_id IS NULL OR c.project_id = ${q.projectId})` : db``}
        ORDER BY last.created_at DESC
        LIMIT 100`;
      const locale = q.locale ?? 'en';
      const t = (m: ServerMessage) => renderServerMessage(locale, m);
      return rows.map((r): InboxItem => {
        const conversationId = inboxConversationId.thread(r.channelId, r.rootId);
        const dm = r.channelKind === 'dm' || r.channelKind === 'group_dm';
        const who = r.lastAuthorName ?? (r.lastAuthorKind === 'system' ? 'Hive5' : t(sm('card.someone')));
        const text = plainText(r.rootBody, 80) || t(sm('card.attachment'));
        return {
          id: conversationId,
          conversationId,
          kind: 'thread_reply',
          tags: [...INBOX_KIND_TAGS.thread_reply],
          title: t(dm ? sm('card.threadInDm', { text }) : sm('card.threadIn', { channel: r.channelName, text })),
          // a system reply (archive notice, handoff, …) in the viewer's language, like the conversation panel
          preview: `${who}: ${plainText(messageBody(locale, { authorKind: r.lastAuthorKind, body: r.lastBody, metadata: r.lastMetadata }, q.userId))}`,
          link: messageLink(r.channelId, r.lastId, r.rootId),
          at: r.lastAt,
          unread: !r.myLastAt || r.lastAt > r.myLastAt,
          needsAction: false,
          projectId: r.projectId,
          channelId: r.channelId,
          threadId: r.rootId,
          messageId: r.lastId,
          from: {
            kind: r.lastAuthorKind,
            ...(r.lastAuthorId ? { id: r.lastAuthorId } : {}),
            name: who,
          },
          reply: {
            kind: 'message',
            channelId: r.channelId,
            threadId: r.rootId,
          },
          ref: {
            channelId: r.channelId,
            threadId: r.rootId,
            newReplies: String(r.newReplies),
          },
        };
      });
    },
  };
}

/** "<agent> finished the work", … (PLQ-490: in the viewer's language) */
function runTitle(agent: string, status: string): ServerMessage {
  switch (status) {
    case 'succeeded':
      return sm('card.run.succeeded', { agent });
    case 'failed':
      return sm('card.run.failed', { agent });
    case 'cancelled':
      return sm('card.run.cancelled', { agent });
    case 'blocked':
      return sm('card.run.blocked', { agent });
    case 'running':
      return sm('card.run.running', { agent });
    case 'queued':
      return sm('card.run.queued', { agent });
    case 'waiting_for_runner':
      return sm('card.run.waitingForRunner', { agent });
    default:
      return sm('card.run.other', { agent, status });
  }
}

/** Runs on the person's account (or executed by them): finished in the last 7 days, or blocked. */
export function agentActivitySource(db: Queryable): InboxContributor {
  return {
    id: 'agent-activity',
    async collect(q) {
      const rows = await db<
        {
          id: Id;
          agentId: Id;
          agentName: string;
          status: string;
          result: string | null;
          error: string | null;
          prompt: string;
          at: string;
          projectId: Id | null;
          channelId: Id | null;
          threadId: Id | null;
          waiting: boolean;
        }[]
      >`
        -- PLQ-609: the run's project column (its own, task's, workflow run's or channel's project)
        SELECT r.id, r.agent_id, a.name AS agent_name, r.status, left(r.result, 400) AS result, left(r.error, 400) AS error, left(coalesce(r.context ->> 'runTitle', r.prompt), 200) AS prompt,
               coalesce(r.finished_at, r.started_at) AS at, r.project_id::text AS project_id,
               r.context ->> 'channelId' AS channel_id, r.context ->> 'threadId' AS thread_id,
               -- PLQ-617 (D67 b1 c1): "Wait for me" and its resume window still open
               (r.context ->> 'waitForMe' = 'true' AND r.resume_window_ms IS NOT NULL AND r.resume_released_at IS NULL
                 AND r.status IN ('succeeded', 'failed', 'cancelled')
                 AND r.finished_at + r.resume_window_ms * interval '1 millisecond' > now()) AS waiting
        FROM agent_runs r JOIN agents a ON a.id = r.agent_id
        WHERE r.org_id = ${q.orgId} AND (r.acting_user_id = ${q.userId} OR r.executor_user_id = ${q.userId})
          AND NOT (r.context ? 'ownerCommand')
          AND (r.status = 'blocked' OR r.finished_at > now() - interval '7 days')
          ${q.projectId ? db`AND (r.project_id IS NULL OR r.project_id = ${q.projectId})` : db``}
        ORDER BY coalesce(r.finished_at, r.started_at) DESC
        LIMIT 60`;
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      return rows.map((r): InboxItem => {
        const conversationId = inboxConversationId.agentRun(r.id);
        const channelId = r.channelId && uuid.test(r.channelId) ? r.channelId : null;
        const threadId = r.threadId && uuid.test(r.threadId) ? r.threadId : null;
        const detail = r.status === 'succeeded' ? r.result : r.status === 'failed' || r.status === 'cancelled' ? r.error : null;
        return {
          id: conversationId,
          conversationId,
          kind: 'agent_activity',
          tags: [...INBOX_KIND_TAGS.agent_activity],
          // PLQ-617: "finished, waiting for you" while the window is open (not "needs a decision":
          // nothing waits for an approval, so the chip stays neutral, D15)
          title: renderServerMessage(q.locale ?? 'en', r.waiting ? sm('card.run.waitingForYou', { agent: r.agentName }) : runTitle(r.agentName, r.status)),
          preview: plainText(detail || r.prompt),
          link: `/agents/runs/${r.id}`,
          at: r.at,
          unread: true,
          needsAction: r.status === 'blocked',
          projectId: r.projectId && uuid.test(r.projectId) ? r.projectId : null,
          channelId,
          threadId,
          from: { kind: 'agent', id: r.agentId, name: r.agentName },
          reply: channelId ? { kind: 'message', channelId, threadId } : { kind: 'none' },
          ref: { runId: r.id, agentId: r.agentId, status: r.status, ...(r.waiting ? { waiting: '1' } : {}) },
        };
      });
    },
  };
}

/** Unsent replies saved from the inbox details panel. */
export function draftsSource(db: Queryable, repo: InboxRepo): InboxContributor {
  return {
    id: 'drafts',
    async collect(q) {
      const drafts = await repo.drafts(q.orgId, q.userId);
      if (drafts.length === 0) return [];
      const channels = await db<{ id: Id; name: string; kind: string; projectId: Id | null }[]>`
        SELECT id, name, kind, project_id FROM chat_channels WHERE id = ANY(${drafts.map((d) => d.channelId)}::uuid[])`;
      const byId = new Map(channels.map((c) => [c.id, c]));
      return drafts.flatMap((d): InboxItem[] => {
        const c = byId.get(d.channelId);
        if (!c) return [];
        if (q.projectId && c.projectId && c.projectId !== q.projectId) return [];
        const conversationId = inboxConversationId.draft(d.channelId, d.threadId);
        const dm = c.kind === 'dm' || c.kind === 'group_dm';
        const title = d.threadId ? (dm ? sm('card.draftThreadDm') : sm('card.draftThreadChannel', { channel: c.name })) : dm ? sm('card.draftDm') : sm('card.draftChannel', { channel: c.name });
        return [
          {
            id: conversationId,
            conversationId,
            kind: 'draft',
            tags: [...INBOX_KIND_TAGS.draft],
            title: renderServerMessage(q.locale ?? 'en', title),
            preview: plainText(d.body),
            link: d.threadId ? messageLink(d.channelId, d.threadId, d.threadId) : `/chat/${d.channelId}`,
            at: d.updatedAt,
            unread: false,
            needsAction: false,
            projectId: c.projectId,
            channelId: d.channelId,
            threadId: d.threadId,
            from: null,
            reply: {
              kind: 'message',
              channelId: d.channelId,
              threadId: d.threadId,
            },
            ref: {
              channelId: d.channelId,
              ...(d.threadId ? { threadId: d.threadId } : {}),
            },
          },
        ];
      });
    },
  };
}

/** The person's reminders: from the `reminders` service, else from the event mirror. */
export async function listReminders(reminders: RemindersServiceShim | null, repo: InboxRepo, orgId: Id, userId: Id): Promise<{ reminders: Reminder[]; source: 'service' | 'mirror' }> {
  if (reminders) {
    const list = await reminders.listForUser({
      orgId,
      userId,
      statuses: ['pending', 'fired'],
    });
    // never trust a service to filter by owner: reminders are private
    return {
      reminders: list.filter((r) => r.userId === userId && r.orgId === orgId),
      source: 'service',
    };
  }
  return {
    reminders: await repo.mirroredReminders(orgId, userId),
    source: 'mirror',
  };
}

/** Fired reminders (time has come, not done) as inbox items. */
export function remindersSource(db: Queryable, reminders: () => RemindersServiceShim | null, repo: InboxRepo): InboxContributor {
  return {
    id: 'reminders',
    async collect(q: InboxQuery) {
      const { reminders: list } = await listReminders(reminders(), repo, q.orgId, q.userId);
      const now = Date.now();
      const due = list.filter((r) => r.status === 'fired' || (r.status === 'pending' && Date.parse(r.remindAt) <= now));
      const channelIds = [...new Set(due.flatMap((r) => (r.target.kind === 'message' ? [r.target.channelId] : [])))];
      const projects = channelIds.length
        ? new Map((await db<{ id: Id; projectId: Id | null }[]>`SELECT id, project_id FROM chat_channels WHERE id = ANY(${channelIds}::uuid[])`).map((c) => [c.id, c.projectId]))
        : new Map<Id, Id | null>();
      return due.map((r) => reminderToItem(r, r.target.kind === 'message' ? (projects.get(r.target.channelId) ?? null) : null, q.locale ?? 'en'));
    },
  };
}
