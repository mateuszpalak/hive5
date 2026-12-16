import { z } from 'zod';
import { inboxConversationId, type ConversationResponse, type Id, type ServerMessage } from '@hive/contracts';
import { notFound, renderServerMessage, sm, parseRequest } from '../../../sdk.ts';
import type { InboxDraft } from '../inbox-repo.ts';
import { messageBody } from '../text.ts';
import type { InboxRoutes } from './access.ts';
import { uuid } from './schemas.ts';

const MENTION_MARKUP_RE = /@\[([^\]\n]{1,120})\]\((?:user|agent):[0-9a-f-]{36}\)/gi;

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

export function registerConversationRoutes(rt: InboxRoutes): void {
  const { ctx, repo, requireInbox, changed, channelAccess, member } = rt;

  ctx.app.get('/inbox/conversation', member, async (req): Promise<ConversationResponse> => {
    const who = await requireInbox(req);
    const q = parseRequest(z.object({ channelId: uuid, threadId: uuid.optional() }), req.query);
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
        body: r.deletedAt ? t(sm('card.messageDeleted')) : messageBody(who.locale, r, who.userId).replace(MENTION_MARKUP_RE, (_m, name: string) => `@${name}`),
        createdAt: r.createdAt,
        replyCount: r.replyCount,
      })),
    };
  });

  ctx.app.get('/inbox/drafts', member, async (req): Promise<{ draft: InboxDraft | null }> => {
    const who = await requireInbox(req);
    const q = parseRequest(z.object({ channelId: uuid, threadId: uuid.optional() }), req.query);
    return {
      draft: await repo.draft(who.orgId, who.userId, q.channelId, q.threadId ?? null),
    };
  });

  ctx.app.put('/inbox/drafts', { ...member, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req): Promise<{ draft: InboxDraft | null }> => {
    const who = await requireInbox(req);
    const body = parseRequest(
      z.object({
        channelId: uuid,
        threadId: uuid.nullable().default(null),
        body: z.string().max(40000),
      }),
      req.body,
    );
    await channelAccess(who.orgId, who.userId, body.channelId);
    const draft = await repo.saveDraft(who.orgId, who.userId, body.channelId, body.threadId, body.body);
    changed(who.userId, inboxConversationId.draft(body.channelId, body.threadId));
    return { draft };
  });
}
