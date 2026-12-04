import { z } from 'zod';
import {
  INBOX_FILTERS,
  PREVIEW_FEATURE_IDS,
  inboxConversationId,
  inboxItemMatches,
  snoozeReminderBodySchema,
  type DashboardContributor,
  type Id,
  type InboxContributor,
  type InboxCountResponse,
  type InboxItem,
  type InboxQuery,
  type InboxResponse,
  type InboxService,
  type OrgRole,
  type Reminder,
  type ServerLocale,
  type ServerMessage,
} from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, notFound, renderServerMessage, sm } from '../../sdk.ts';
import { CONTRIBUTOR_TIMEOUT_MS, withTimeout } from './aggregate.ts';
import { applyState, buildResponse, collapseItems, countBadge } from './inbox.ts';
import { createInboxRepo, type InboxDraft } from './inbox-repo.ts';
import { agentActivitySource, decisionsSource, draftsSource, listReminders, remindersSource, threadsSource } from './inbox-sources.ts';
import { remindersService, usageService } from './shims.ts';
import { dashboardUsage, type DashboardUsageResponse } from './usage.ts';
import { viewerLocale } from './locale.ts';
import { messageBody } from './text.ts';

/**
 * Inbox (PLAN §15.1 p.9, preview feature `inbox`) + the "Reminders" and "Agent cost"
 * dashboard widgets. All routes live under /api/dashboard:
 *
 *   GET  /inbox?filter=&projectId=&before=&limit=     items + unread counts per filter
 *   GET  /inbox/count?projectId=                      the Inbox tab's counter (unread or needs action)
 *   POST /inbox/state        { items: [{ id, conversationId }], read?, done?, snoozedUntil? }
 *   POST /inbox/read-all     { filter, projectId? }
 *   GET  /inbox/conversation?channelId=&threadId=     messages for the details panel
 *   GET  /inbox/drafts?channelId=&threadId=           PUT /inbox/drafts { channelId, threadId, body }
 *   POST /inbox/reminders/:id/snooze { remindAt }     POST /inbox/reminders/:id/done
 *   GET  /reminders                                   widget: due + upcoming (not behind the flag)
 *   GET  /usage?tzOffset=                             widget: cost today / 7 days per agent
 */

export interface ConversationMessage {
  id: Id;
  threadId: Id | null;
  author: { kind: 'user' | 'agent' | 'system'; id: Id | null; name: string };
  body: string;
  createdAt: string;
  replyCount: number;
}

export interface ConversationResponse {
  channel: { id: Id; name: string; kind: string; projectId: Id | null };
  threadId: Id | null;
  canWrite: boolean;
  messages: ConversationMessage[];
  /** saved inbox draft of this conversation */
  draft: string;
}

export interface RemindersWidgetResponse {
  due: Reminder[];
  upcoming: Reminder[];
  source: 'service' | 'mirror';
}

const uuid = z.string().uuid();
const MENTION_MARKUP_RE = /@\[([^\]\n]{1,120})\]\((?:user|agent):[0-9a-f-]{36}\)/gi;
const MAX_STATE_ITEMS = 200;
/** registered contributors that replace a built-in source (the chat module's own reminders) */
const BUILTIN_ALIASES: Record<string, string[]> = { reminders: ['chat.reminders'] };
const PRUNE_MS = 24 * 3600_000;

const itemRef = z.object({
  id: z.string().min(1).max(300),
  conversationId: z.string().min(1).max(300),
});
const stateBody = z
  .object({
    items: z.array(itemRef).min(1).max(MAX_STATE_ITEMS),
    read: z.boolean().optional(),
    done: z.boolean().optional(),
    snoozedUntil: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .refine((b) => b.read !== undefined || b.done !== undefined || b.snoozedUntil !== undefined, { message: 'No state change' });

const listQuery = z.object({
  filter: z.enum(INBOX_FILTERS).default('all'),
  projectId: uuid.optional(),
  before: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export function registerInbox(ctx: ModuleContext, dashboardContributors: () => DashboardContributor[]): void {
  const repo = createInboxRepo(ctx.db);
  const registered = new Map<string, InboxContributor>();
  const service: InboxService = {
    register(c) {
      registered.set(c.id, c);
    },
  };
  ctx.services.provide('inbox', service);

  const onError = (id: string, err: unknown) => ctx.log.warn({ err, contributor: id }, 'inbox source failed');
  const builtins: InboxContributor[] = [
    decisionsSource(ctx.db, dashboardContributors, (id, err) => ctx.log.warn({ err, contributor: id }, 'dashboard contributor failed (inbox)')),
    threadsSource(ctx.db),
    agentActivitySource(ctx.db),
    draftsSource(ctx.db, repo),
    remindersSource(ctx.db, () => remindersService(ctx), repo),
  ];

  /** a built-in source is replaced by a registered contributor with the same id (or an alias) */
  function sources(): InboxContributor[] {
    const replaced = (id: string) => registered.has(id) || (BUILTIN_ALIASES[id] ?? []).some((a) => registered.has(a));
    return [...builtins.filter((b) => !replaced(b.id)), ...registered.values()];
  }

  /** every visible item of the person (state applied), plus failed source ids */
  async function collect(q: Omit<InboxQuery, 'filter' | 'before' | 'limit'>): Promise<{ items: InboxItem[]; unavailable: string[] }> {
    const query: InboxQuery = { ...q, filter: 'all', before: null, limit: 500 };
    const results = await Promise.all(
      sources().map(async (s) => {
        try {
          return {
            id: s.id,
            items: await withTimeout(s.collect(query), CONTRIBUTOR_TIMEOUT_MS),
          };
        } catch (err) {
          onError(s.id, err);
          return { id: s.id, items: null };
        }
      }),
    );
    const collapsed = collapseItems(results.map((r) => r.items ?? []));
    const states = await repo.states(q.orgId, q.userId);
    return {
      items: applyState(collapsed, states),
      unavailable: results.filter((r) => r.items === null).map((r) => r.id),
    };
  }

  async function requireInbox(req: FastifyRequest): Promise<{ orgId: Id; userId: Id; role: OrgRole; locale: ServerLocale }> {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const features = ctx.services.optional('features');
    if (
      features &&
      !(await features.isEnabled(PREVIEW_FEATURE_IDS.inbox, {
        orgId: org.id,
        userId: user.id,
      }))
    ) {
      // the org flag wins over the person's toggle: tell the two cases apart
      const orgOn = await features.isOrgEnabled(PREVIEW_FEATURE_IDS.inbox, org.id).catch(() => true);
      throw notFound(orgOn ? sm('inboxTurnedOff') : sm('inboxTurnedOffByAdmin'));
    }
    return { orgId: org.id, userId: user.id, role: org.role, locale: await viewerLocale(ctx, req, user.id) };
  }

  async function checkProject(orgId: Id, projectId: Id | undefined): Promise<void> {
    if (!projectId) return;
    const p = await ctx.identity.getProject(projectId);
    if (!p || p.orgId !== orgId) throw badRequest(sm('unknownProject'));
  }

  const changed = (userId: Id, conversationId?: string) =>
    void ctx.bus.emit('inbox.changed', { userId, ...(conversationId ? { conversationId } : {}) }, { audience: { users: [userId] } }).catch(() => {});

  async function channelAccess(orgId: Id, userId: Id, channelId: Id): Promise<{ channel: ConversationResponse['channel']; canWrite: boolean }> {
    const [c] = await ctx.db<
      {
        id: Id;
        orgId: Id;
        name: string;
        kind: string;
        projectId: Id | null;
        archivedAt: string | null;
        member: boolean;
      }[]
    >`
      SELECT c.id, c.org_id, c.name, c.kind, c.project_id, c.archived_at,
             EXISTS (SELECT 1 FROM chat_channel_members cm WHERE cm.channel_id = c.id AND cm.member_kind = 'user' AND cm.member_id = ${userId}) AS member
      FROM chat_channels c WHERE c.id = ${channelId}`;
    if (!c || c.orgId !== orgId) throw notFound(sm('conversationNotFound'));
    const chat = ctx.services.optional('chat');
    const canRead = chat ? await chat.canRead(userId, channelId) : c.kind === 'public' || c.member;
    if (!canRead) throw notFound(sm('conversationNotFound'));
    const canWrite = chat ? await chat.canWrite(userId, channelId) : !c.archivedAt && (c.member || c.kind === 'public');
    return {
      channel: { id: c.id, name: c.name, kind: c.kind, projectId: c.projectId },
      canWrite,
    };
  }

  const member = { preHandler: ctx.auth.requireOrgRole('member') };

  ctx.app.get('/inbox', member, async (req): Promise<InboxResponse> => {
    const who = await requireInbox(req);
    const q = listQuery.parse(req.query);
    if (q.filter === 'project' && !q.projectId) throw badRequest(sm('chooseProject'));
    await checkProject(who.orgId, q.projectId);
    const { items, unavailable } = await collect({
      ...who,
      projectId: q.projectId ?? null,
    });
    return buildResponse(items, {
      filter: q.filter,
      projectId: q.projectId ?? null,
      before: q.before ?? null,
      limit: q.limit,
      unavailable,
    });
  });

  ctx.app.get('/inbox/count', member, async (req): Promise<InboxCountResponse> => {
    const who = await requireInbox(req);
    const q = z.object({ projectId: uuid.optional() }).parse(req.query);
    await checkProject(who.orgId, q.projectId);
    const { items } = await collect({ ...who, projectId: q.projectId ?? null });
    return countBadge(items, q.projectId ?? null);
  });

  ctx.app.post('/inbox/state', member, async (req) => {
    const who = await requireInbox(req);
    const body = stateBody.parse(req.body);
    if (body.snoozedUntil && Date.parse(body.snoozedUntil) <= Date.now()) throw badRequest(sm('snoozeTimeMustFuture'));
    await repo.patch(who.orgId, who.userId, body.items, {
      ...(body.read !== undefined ? { read: body.read } : {}),
      ...(body.done !== undefined ? { done: body.done } : {}),
      // snoozing makes the item unread again when it comes back
      ...(body.snoozedUntil !== undefined
        ? {
            snoozedUntil: body.snoozedUntil,
            ...(body.snoozedUntil
              ? {
                  ...(body.read === undefined ? { read: false } : {}),
                  ...(body.done === undefined ? { done: false } : {}),
                }
              : {}),
          }
        : {}),
    });
    changed(who.userId, body.items.length === 1 ? body.items[0]!.conversationId : undefined);
    return { ok: true };
  });

  ctx.app.post('/inbox/read-all', member, async (req) => {
    const who = await requireInbox(req);
    const body = z
      .object({
        filter: z.enum(INBOX_FILTERS).default('all'),
        projectId: uuid.nullable().optional(),
      })
      .parse(req.body ?? {});
    await checkProject(who.orgId, body.projectId ?? undefined);
    const { items } = await collect({
      ...who,
      projectId: body.projectId ?? null,
    });
    const unread = items.filter((i) => i.unread && inboxItemMatches(i, body.filter, body.projectId ?? null)).map((i) => ({ id: i.id, conversationId: i.conversationId }));
    for (let i = 0; i < unread.length; i += MAX_STATE_ITEMS) await repo.patch(who.orgId, who.userId, unread.slice(i, i + MAX_STATE_ITEMS), { read: true });
    if (unread.length) changed(who.userId);
    return { marked: unread.length };
  });

  ctx.app.get('/inbox/conversation', member, async (req): Promise<ConversationResponse> => {
    const who = await requireInbox(req);
    const q = z.object({ channelId: uuid, threadId: uuid.optional() }).parse(req.query);
    const access = await channelAccess(who.orgId, who.userId, q.channelId);
    const rows = q.threadId
      ? await ctx.db<MessageRow[]>`
          SELECT * FROM (
            SELECT m.id, m.thread_id, m.author_kind, m.author_id, m.body, m.metadata, m.created_at, m.reply_count, m.deleted_at, coalesce(u.name, a.name) AS author_name
            FROM chat_messages m LEFT JOIN users u ON m.author_kind = 'user' AND u.id = m.author_id LEFT JOIN agents a ON m.author_kind = 'agent' AND a.id = m.author_id
            WHERE m.channel_id = ${q.channelId} AND (m.id = ${q.threadId} OR m.thread_id = ${q.threadId}) AND (m.deleted_at IS NULL OR m.id = ${q.threadId})
            ORDER BY m.created_at DESC LIMIT 60) x ORDER BY created_at`
      : await ctx.db<MessageRow[]>`
          SELECT * FROM (
            SELECT m.id, m.thread_id, m.author_kind, m.author_id, m.body, m.metadata, m.created_at, m.reply_count, m.deleted_at, coalesce(u.name, a.name) AS author_name
            FROM chat_messages m LEFT JOIN users u ON m.author_kind = 'user' AND u.id = m.author_id LEFT JOIN agents a ON m.author_kind = 'agent' AND a.id = m.author_id
            WHERE m.channel_id = ${q.channelId} AND m.thread_id IS NULL AND m.deleted_at IS NULL
            ORDER BY m.created_at DESC LIMIT 30) x ORDER BY created_at`;
    if (q.threadId && !rows.some((r) => r.id === q.threadId)) throw notFound(sm('threadNotFound'));
    const draft = await repo.draft(who.orgId, who.userId, q.channelId, q.threadId ?? null);
    const t = (m: ServerMessage) => renderServerMessage(who.locale, m);
    return {
      ...access,
      threadId: q.threadId ?? null,
      draft: draft?.body ?? '',
      messages: rows.map((r) => ({
        id: r.id,
        threadId: r.threadId,
        author: {
          kind: r.authorKind,
          id: r.authorId,
          name: r.authorName ?? (r.authorKind === 'system' ? 'Hive5' : t(sm('card.unknownAuthor'))),
        },
        body: r.deletedAt ? t(sm('card.messageDeleted')) : messageBody(who.locale, r).replace(MENTION_MARKUP_RE, (_m, name: string) => `@${name}`),
        createdAt: r.createdAt,
        replyCount: r.replyCount,
      })),
    };
  });

  ctx.app.get('/inbox/drafts', member, async (req): Promise<{ draft: InboxDraft | null }> => {
    const who = await requireInbox(req);
    const q = z.object({ channelId: uuid, threadId: uuid.optional() }).parse(req.query);
    return {
      draft: await repo.draft(who.orgId, who.userId, q.channelId, q.threadId ?? null),
    };
  });

  ctx.app.put('/inbox/drafts', { ...member, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req): Promise<{ draft: InboxDraft | null }> => {
    const who = await requireInbox(req);
    const body = z
      .object({
        channelId: uuid,
        threadId: uuid.nullable().default(null),
        body: z.string().max(40000),
      })
      .parse(req.body);
    await channelAccess(who.orgId, who.userId, body.channelId);
    const draft = await repo.saveDraft(who.orgId, who.userId, body.channelId, body.threadId, body.body);
    changed(who.userId, inboxConversationId.draft(body.channelId, body.threadId));
    return { draft };
  });

  // ---- reminders ----------------------------------------------------------------------------

  async function ownReminder(orgId: Id, userId: Id, id: Id): Promise<Reminder> {
    const svc = remindersService(ctx);
    const r = svc ? await svc.get({ id, userId }) : (await listReminders(null, repo, orgId, userId)).reminders.find((x) => x.id === id);
    if (!r || r.userId !== userId || r.orgId !== orgId) throw notFound(sm('reminderNotFound'));
    return r;
  }

  ctx.app.post('/inbox/reminders/:id/snooze', member, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { remindAt } = snoozeReminderBodySchema.parse(req.body);
    if (Date.parse(remindAt) <= Date.now()) throw badRequest(sm('reminderTimeMustFuture'));
    const current = await ownReminder(org.id, user.id, id);
    const svc = remindersService(ctx);
    const reminder = svc
      ? await svc.snooze({ id, userId: user.id, remindAt })
      : {
          ...current,
          status: 'pending' as const,
          remindAt,
          snoozeCount: current.snoozeCount + 1,
          firedAt: null,
          updatedAt: new Date().toISOString(),
        };
    if (!svc) await repo.mirrorReminder(reminder);
    const conversationId = inboxConversationId.reminder(id);
    // also hide it in the inbox until then (it comes back as unread)
    await repo.patch(org.id, user.id, [{ id: conversationId, conversationId }], { snoozedUntil: remindAt, read: false, done: false });
    changed(user.id, conversationId);
    return { reminder, propagated: !!svc };
  });

  ctx.app.post('/inbox/reminders/:id/done', member, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const current = await ownReminder(org.id, user.id, id);
    const svc = remindersService(ctx);
    const now = new Date().toISOString();
    const reminder = svc
      ? await svc.complete({ id, userId: user.id })
      : {
          ...current,
          status: 'done' as const,
          completedAt: now,
          updatedAt: now,
        };
    if (!svc) await repo.mirrorReminder(reminder);
    const conversationId = inboxConversationId.reminder(id);
    await repo.patch(org.id, user.id, [{ id: conversationId, conversationId }], { done: true, read: true });
    changed(user.id, conversationId);
    return { reminder, propagated: !!svc };
  });

  ctx.app.get('/reminders', member, async (req): Promise<RemindersWidgetResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { reminders, source } = await listReminders(remindersService(ctx), repo, org.id, user.id);
    const now = Date.now();
    const isDue = (r: Reminder) => r.status === 'fired' || (r.status === 'pending' && Date.parse(r.remindAt) <= now);
    const sortAt = (a: Reminder, b: Reminder) => Date.parse(a.remindAt) - Date.parse(b.remindAt);
    return {
      due: reminders.filter(isDue).sort(sortAt).slice(0, 20),
      upcoming: reminders
        .filter((r) => r.status === 'pending' && !isDue(r))
        .sort(sortAt)
        .slice(0, 20),
      source,
    };
  });

  // mirror of reminder events (fallback when no reminders service is provided)
  ctx.bus.on('reminder.changed', (p) => repo.mirrorReminder(p.reminder, p.change === 'deleted'));
  ctx.bus.on('reminder.fired', (p) => repo.mirrorReminder(p.reminder));

  // ---- usage --------------------------------------------------------------------------------

  ctx.app.get('/usage', member, async (req): Promise<DashboardUsageResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { tzOffset } = z
      .object({
        tzOffset: z.coerce.number().int().min(-840).max(840).default(0),
      })
      .parse(req.query);
    return dashboardUsage(
      { db: ctx.db, log: ctx.log, service: usageService(ctx) },
      {
        orgId: org.id,
        userId: user.id,
        admin: org.role !== 'member',
        tzOffsetMin: tzOffset,
      },
    );
  });

  let timer: NodeJS.Timeout | null = null;
  ctx.onReady(() => {
    if (!ctx.config.modules.dashboardBackground) return;
    timer = setInterval(() => void repo.prune().catch((err: unknown) => ctx.log.warn({ err }, 'inbox state prune failed')), PRUNE_MS);
    timer.unref();
  });
  ctx.onClose(() => {
    if (timer) clearInterval(timer);
  });
}

interface MessageRow {
  id: Id;
  threadId: Id | null;
  authorKind: 'user' | 'agent' | 'system';
  authorId: Id | null;
  authorName: string | null;
  body: string;
  metadata: unknown;
  createdAt: string;
  replyCount: number;
  deletedAt: string | null;
}
