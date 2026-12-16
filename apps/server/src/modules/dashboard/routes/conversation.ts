import { z } from 'zod';
import { inboxConversationId, type ConversationResponse, type ServerMessage } from '@hive/contracts';
import { notFound, renderServerMessage, ServiceUnavailableError, sm, parseRequest } from '../../../sdk.ts';
import type { InboxDraft } from '../inbox-repo.ts';
import { messageBody } from '../text.ts';
import type { InboxRoutes } from './access.ts';
import { uuid } from './schemas.ts';

const MENTION_MARKUP_RE = /@\[([^\]\n]{1,120})\]\((?:user|agent):[0-9a-f-]{36}\)/gi;

const THREAD_PREVIEW_LIMIT = 60;
const CHANNEL_PREVIEW_LIMIT = 30;

export function registerConversationRoutes(rt: InboxRoutes): void {
  const { ctx, repo, requireInbox, changed, channelAccess, member } = rt;

  ctx.app.get('/inbox/conversation', member, async (req): Promise<ConversationResponse> => {
    const who = await requireInbox(req);
    const q = parseRequest(z.object({ channelId: uuid, threadId: uuid.optional() }), req.query);
    const access = await channelAccess(who.orgId, who.userId, q.channelId);
    const chat = ctx.services.optional('chat');
    if (!chat) throw new ServiceUnavailableError('chat');
    const rows = await chat.conversationPreview({ channelId: q.channelId, threadId: q.threadId ?? null, limit: q.threadId ? THREAD_PREVIEW_LIMIT : CHANNEL_PREVIEW_LIMIT });
    if (q.threadId && !rows.some((r) => r.message.id === q.threadId)) throw notFound(sm('threadNotFound'));
    const draft = await repo.draft(who.orgId, who.userId, q.channelId, q.threadId ?? null);
    const t = (m: ServerMessage) => renderServerMessage(who.locale, m);
    return {
      ...access,
      threadId: q.threadId ?? null,
      draft: draft?.body ?? '',
      messages: rows.map(({ message: m, authorName }) => ({
        id: m.id,
        threadId: m.threadId,
        author: {
          kind: m.author.kind,
          id: m.author.id ?? null,
          name: authorName ?? (m.author.kind === 'system' ? 'Hive5' : t(sm('card.unknownAuthor'))),
        },
        body: m.deletedAt
          ? t(sm('card.messageDeleted'))
          : messageBody(who.locale, { authorKind: m.author.kind, body: m.body, metadata: m.metadata }, who.userId).replace(MENTION_MARKUP_RE, (_m, name: string) => `@${name}`),
        createdAt: m.createdAt,
        replyCount: m.replyCount,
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
