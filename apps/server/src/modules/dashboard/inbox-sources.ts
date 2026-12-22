import {
  INBOX_KIND_TAGS,
  inboxConversationId,
  TERMINAL_RUN_STATUSES,
  type DashboardContributor,
  type DashboardDecision,
  type Id,
  type InboxContributor,
  type InboxItem,
  type InboxQuery,
  type Reminder,
  type ServerMessage,
} from '@hive/contracts';
import { renderServerMessage, sm, type Queryable } from '../../sdk.ts';
import { aggregate } from './aggregate.ts';
import { decisionToItem, messageLink, reminderToItem } from './inbox.ts';
import type { InboxRepo } from './inbox-repo.ts';
import type { RemindersServiceShim } from './shims.ts';
import { plainText } from './text.ts';

export const BUILTIN_SOURCE_IDS = ['decisions', 'agent-activity', 'tasks-assigned', 'drafts', 'reminders'] as const;

export { plainText } from './text.ts';

const CHAT_MESSAGE_DECISIONS = new Set<DashboardDecision['kind']>(['mention', 'dm']);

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
      return merged.decisions.filter((d) => !CHAT_MESSAGE_DECISIONS.has(d.kind)).map(decisionToItem);
    },
  };
}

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
                 AND r.status IN ${db(TERMINAL_RUN_STATUSES)}
                 AND r.finished_at + r.resume_window_ms * interval '1 millisecond' > now()) AS waiting
        FROM agent_runs r JOIN agents a ON a.id = r.agent_id
        WHERE r.org_id = ${q.orgId} AND (r.acting_user_id = ${q.userId} OR r.executor_user_id = ${q.userId})
          AND NOT (r.context ? 'ownerCommand')
          AND (NOT (r.context ? 'chatMessageId') OR r.status = 'blocked' OR r.context ->> 'waitForMe' = 'true')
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

export function assignedTasksSource(db: Queryable): InboxContributor {
  return {
    id: 'tasks-assigned',
    async collect(q) {
      const rows = await db<{ taskId: Id; title: string; projectId: Id; at: string; actorKind: 'user' | 'agent' | 'system'; actorId: Id | null; actorName: string | null }[]>`
        SELECT DISTINCT ON (t.id) t.id AS task_id, t.title, t.project_id, a.created_at AS at, a.actor_kind, a.actor_id,
               coalesce(u.name, ag.name) AS actor_name
        FROM tasks t
        JOIN task_activity a ON a.task_id = t.id
        LEFT JOIN users u ON a.actor_kind = 'user' AND u.id = a.actor_id
        LEFT JOIN agents ag ON a.actor_kind = 'agent' AND ag.id = a.actor_id
        WHERE t.org_id = ${q.orgId} AND t.assignee_kind = 'user' AND t.assignee_id = ${q.userId}
          AND a.created_at > now() - interval '7 days'
          AND NOT (a.actor_kind = 'user' AND a.actor_id = ${q.userId})
          AND (
            (a.kind = 'assigned' AND a.data -> 'to' ->> 'kind' = 'user' AND a.data -> 'to' ->> 'id' = ${q.userId}::text)
            OR (a.kind = 'created' AND NOT EXISTS (SELECT 1 FROM task_activity x WHERE x.task_id = t.id AND x.kind = 'assigned'))
          )
          ${q.projectId ? db`AND t.project_id = ${q.projectId}` : db``}
        ORDER BY t.id, a.seq DESC
        LIMIT 60`;
      return rows.map((r): InboxItem => {
        const conversationId = inboxConversationId.taskAssigned(r.taskId);
        const name = r.actorName ?? 'Hive5';
        return {
          id: conversationId,
          conversationId,
          kind: 'task_assigned',
          tags: [...INBOX_KIND_TAGS.task_assigned],
          title: renderServerMessage(q.locale ?? 'en', sm('notify.taskAssigned')),
          preview: plainText(r.title),
          link: `/tasks/${r.taskId}`,
          at: r.at,
          unread: true,
          needsAction: false,
          projectId: r.projectId,
          from: r.actorKind === 'system' || !r.actorId ? { kind: 'system', name } : { kind: r.actorKind, id: r.actorId, name },
          reply: { kind: 'none' },
          ref: { taskId: r.taskId },
        };
      });
    },
  };
}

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

export async function listReminders(reminders: RemindersServiceShim | null, repo: InboxRepo, orgId: Id, userId: Id): Promise<{ reminders: Reminder[]; source: 'service' | 'mirror' }> {
  if (reminders) {
    const list = await reminders.listForUser({
      orgId,
      userId,
      statuses: ['pending', 'fired'],
    });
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
