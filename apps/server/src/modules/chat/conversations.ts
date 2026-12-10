import type { ChatConversation, ChatConversationImport, ChatConversationSummary, ClaudeCliTranscript, Id, IsoDate } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../sdk.ts';
import { badRequest, forbidden, notFound, sm } from '../../sdk.ts';
import { MENTION_RE } from './mentions.ts';
import type { Access, Chat } from './service.ts';

/**
 * PLQ-407: tabs of a private conversation (DM / group DM). Every tab is a separate conversation
 * with its own history; the main tab ("Main") is the channel itself; its messages have no
 * `conversation_id`. Title and archive are shared by everybody in the DM; the read position and
 * "closed" (hidden) tabs are per person.
 */

export const MAX_CONVERSATIONS_PER_CHANNEL = 500;
export const MAX_CONVERSATION_TITLE = 80;
const AUTO_TITLE_MAX = 48;

const CONVERSATION_COLS = 'cv.id, cv.channel_id, cv.title, cv.title_source, cv.created_by, cv.created_at, cv.last_message_at, cv.archived_at, cv.import_meta';

interface ConversationRow {
  id: Id;
  channelId: Id;
  title: string;
  titleSource: 'auto' | 'manual';
  createdBy: Id;
  createdAt: IsoDate;
  lastMessageAt: IsoDate | null;
  archivedAt: IsoDate | null;
  importMeta?: ChatConversationImport | null;
}

interface SummaryRow extends ConversationRow {
  hidden: boolean;
  lastReadAt: IsoDate | null;
  unread: number;
  mentions: number;
}

export function toConversation(r: ConversationRow): ChatConversation {
  return {
    id: r.id,
    channelId: r.channelId,
    title: r.title,
    titleSource: r.titleSource,
    createdBy: r.createdBy,
    createdAt: r.createdAt,
    lastMessageAt: r.lastMessageAt,
    archivedAt: r.archivedAt,
    import: r.importMeta ?? null,
  };
}

/**
 * Title of a conversation from its first message: a plain heuristic, no model call: the first
 * line with text, mention markup as `@Name`, markdown decoration and links dropped, cut on a word
 * boundary. '' when nothing readable is left (e.g. only attachments).
 */
export function autoTitle(body: string): string {
  const text = body
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(MENTION_RE, (_all, name: string) => `@${name}`)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .split('\n')
    .map((l) =>
      l
        .replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '')
        .replace(/[*_`~]+/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .find((l) => /[\p{L}\p{N}]/u.test(l));
  if (!text) return '';
  if (text.length <= AUTO_TITLE_MAX) return text.replace(/[\s.,;:!?-]+$/u, '') || text;
  const cut = text.slice(0, AUTO_TITLE_MAX);
  const space = cut.lastIndexOf(' ');
  return `${(space > AUTO_TITLE_MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/u, '')}…`;
}

export function isDirectKind(kind: string): boolean {
  return kind === 'dm' || kind === 'group_dm';
}

/** unread / mention counters of messages in `where` for user $1 read up to `readAt` (SQL expr) */
const unreadSql = (where: string, readAt: string) => `
  (SELECT count(*)::int FROM chat_messages m
   WHERE ${where} AND (m.thread_id IS NULL OR m.also_sent_to_channel) AND m.deleted_at IS NULL
     AND m.created_at > coalesce(${readAt}, '-infinity')
     AND NOT (m.author_kind = 'user' AND m.author_id = $1::uuid)
     AND NOT (m.metadata @> '{"streaming": true}'::jsonb)) AS unread,
  (SELECT count(*)::int FROM chat_messages m
   WHERE ${where} AND m.deleted_at IS NULL
     AND m.created_at > coalesce(${readAt}, '-infinity')
     AND m.mentions @> jsonb_build_array(jsonb_build_object('kind', 'user', 'id', $1::text))
     AND NOT m.mentions @> jsonb_build_array(jsonb_build_object('kind', 'user', 'id', $1::text, 'auto', true))) AS mentions`;

export interface ConversationList {
  /** the main tab ("Main"): messages without a conversation */
  main: { unread: number; mentions: number; lastMessageAt: IsoDate | null; lastReadAt: IsoDate | null };
  /** every tab of the conversation (also archived and closed ones), oldest first */
  conversations: ChatConversationSummary[];
}

export class ChatConversations {
  readonly #ctx: ModuleContext;
  readonly #chat: Chat;

  constructor(ctx: ModuleContext, chat: Chat) {
    this.#ctx = ctx;
    this.#chat = chat;
  }

  get #db() {
    return this.#ctx.db;
  }

  async get(conversationId: Id, db: Queryable = this.#db): Promise<ChatConversation | null> {
    if (!isUuidLike(conversationId)) return null;
    const [row] = await db.unsafe<ConversationRow[]>(`SELECT ${CONVERSATION_COLS} FROM chat_conversations cv WHERE cv.id = $1`, [conversationId]);
    return row ? toConversation(row) : null;
  }

  /** A DM / group DM the user may read (tabs exist only there). */
  async #requireDirect(userId: Id, channelId: Id): Promise<Access> {
    const a = await this.#chat.requireRead(userId, channelId);
    if (!isDirectKind(a.channel.kind)) throw badRequest(sm('conversationTabsAvailableOnlyDirectMessages'));
    return a;
  }

  async list(userId: Id, channelId: Id): Promise<ConversationList> {
    const a = await this.#requireDirect(userId, channelId);
    const [main] = await this.#db.unsafe<{ unread: number; mentions: number; lastMessageAt: IsoDate | null; lastReadAt: IsoDate | null }[]>(
      `SELECT ${unreadSql('m.channel_id = $2 AND m.conversation_id IS NULL', 'cm.last_read_at')},
         (SELECT max(m.created_at) FROM chat_messages m WHERE m.channel_id = $2 AND m.conversation_id IS NULL AND m.deleted_at IS NULL) AS last_message_at,
         cm.last_read_at
       FROM (SELECT 1) one
       LEFT JOIN chat_channel_members cm ON cm.channel_id = $2 AND cm.member_kind = 'user' AND cm.member_id = $1`,
      [userId, channelId],
    );
    const rows = await this.#db.unsafe<SummaryRow[]>(
      `SELECT ${CONVERSATION_COLS}, (ccm.hidden_at IS NOT NULL) AS hidden, ccm.last_read_at,
         ${unreadSql('m.conversation_id = cv.id', 'ccm.last_read_at')}
       FROM chat_conversations cv
       LEFT JOIN chat_conversation_members ccm ON ccm.conversation_id = cv.id AND ccm.user_id = $1
       WHERE cv.channel_id = $2
       ORDER BY cv.created_at, cv.id`,
      [userId, channelId],
    );
    const member = a.member !== null;
    return {
      main: { unread: member ? (main?.unread ?? 0) : 0, mentions: member ? (main?.mentions ?? 0) : 0, lastMessageAt: main?.lastMessageAt ?? null, lastReadAt: main?.lastReadAt ?? null },
      conversations: rows.map((r) => ({ ...toConversation(r), hidden: r.hidden, lastReadAt: r.lastReadAt, unread: member ? r.unread : 0, mentions: member ? r.mentions : 0 })),
    };
  }

  async summary(userId: Id, conversationId: Id): Promise<ChatConversationSummary> {
    const conversation = await this.get(conversationId);
    if (!conversation) throw notFound(sm('conversationNotFound'));
    const { conversations } = await this.list(userId, conversation.channelId);
    return conversations.find((c) => c.id === conversationId)!;
  }

  /** "+": a new, empty tab. The title comes from the first message unless one is given. */
  async create(userId: Id, channelId: Id, input: { title?: string } = {}): Promise<ChatConversationSummary> {
    const a = await this.#requireDirect(userId, channelId);
    if (!a.member || !a.canWrite) throw forbidden(a.channel.archivedAt ? sm('conversationArchived') : sm('notParticipantConversation'));
    const title = cleanTitle(input.title ?? '');
    const row = await this.#db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`chat-conversations:${channelId}`}))`;
      const [count] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM chat_conversations WHERE channel_id = ${channelId}`;
      if ((count?.n ?? 0) >= MAX_CONVERSATIONS_PER_CHANNEL) throw badRequest(sm('conversationAlreadyTabsArchivedOnesCount', { MAX_CONVERSATIONS_PER_CHANNEL }));
      const [created] = await tx.unsafe<ConversationRow[]>(
        `INSERT INTO chat_conversations (org_id, channel_id, title, title_source, created_by) VALUES ($1, $2, $3, $4, $5)
         RETURNING id, channel_id, title, title_source, created_by, created_at, last_message_at, archived_at, import_meta`,
        [a.channel.orgId, channelId, title, title ? 'manual' : 'auto', userId],
      );
      await tx`INSERT INTO chat_conversation_members (conversation_id, user_id, last_read_at) VALUES (${created!.id}, ${userId}, now())`;
      return created!;
    });
    const conversation = toConversation(row);
    await this.#ctx.bus.emit('chat.conversation.created', { conversation }, { audience: this.#chat.audience(a.channel) });
    return { ...conversation, hidden: false, lastReadAt: null, unread: 0, mentions: 0 };
  }

  /**
   * Rename / archive / reopen (shared: anyone in the DM who may write) and close / show the tab
   * for myself (`hidden`). Reopening from "Archived" is `{archived: false, hidden: false}`.
   */
  async update(userId: Id, conversationId: Id, patch: { title?: string; archived?: boolean; hidden?: boolean }): Promise<ChatConversationSummary> {
    const conversation = await this.get(conversationId);
    if (!conversation) throw notFound(sm('conversationNotFound'));
    const a = await this.#requireDirect(userId, conversation.channelId);
    if (!a.member) throw forbidden(sm('notParticipantConversation'));
    const shared = patch.title !== undefined || patch.archived !== undefined;
    if (shared && !a.canWrite) throw forbidden(sm('conversationArchived'));
    const sets: Record<string, unknown> = {};
    if (patch.title !== undefined) {
      const title = cleanTitle(patch.title);
      // an emptied title goes back to the automatic one (taken from the first message)
      sets['title'] = title || (await this.#firstMessageTitle(conversationId));
      sets['titleSource'] = title ? 'manual' : 'auto';
    }
    if (patch.archived !== undefined && patch.archived !== (conversation.archivedAt !== null)) {
      sets['archivedAt'] = patch.archived ? new Date().toISOString() : null;
    }
    if (Object.keys(sets).length) {
      await this.#db`UPDATE chat_conversations SET ${this.#db(sets as Record<string, string>)} WHERE id = ${conversationId}`;
      await this.#ctx.audit({
        orgId: a.channel.orgId,
        actor: { kind: 'user', id: userId },
        action: 'chat.conversation.update',
        target: `conversation:${conversationId}`,
        data: { fields: Object.keys(sets) },
      });
    }
    // archiving closes the tab for me too; reopening brings it back
    const hidden = patch.hidden ?? (patch.archived === true ? true : patch.archived === false ? false : undefined);
    if (hidden !== undefined) {
      await this.#db`
        INSERT INTO chat_conversation_members (conversation_id, user_id, hidden_at) VALUES (${conversationId}, ${userId}, ${hidden ? new Date().toISOString() : null})
        ON CONFLICT (conversation_id, user_id) DO UPDATE SET hidden_at = EXCLUDED.hidden_at`;
    }
    const updated = (await this.get(conversationId))!;
    if (Object.keys(sets).length) await this.#ctx.bus.emit('chat.conversation.updated', { conversation: updated }, { audience: this.#chat.audience(a.channel) });
    else if (hidden !== undefined) await this.#ctx.bus.emit('chat.conversation.updated', { conversation: updated }, { audience: { users: [userId] } });
    return this.summary(userId, conversationId);
  }

  /**
   * PLQ-638 (D88): delete a tab for good: its messages (thread replies too), their attachments and
   * the stored files nothing else uses, and, through the agents service, the content of its runs
   * (their usage and cost stay, D11). Only in a DM / group DM where the caller is the only person
   * (the others are agents); a conversation with other people keeps archive and close only (D14).
   * The main tab is the DM itself and is not a conversation row, so it cannot be deleted here.
   * While an agent still works in the tab the delete is refused (409) and nothing changes.
   */
  async remove(userId: Id, conversationId: Id): Promise<void> {
    const conversation = await this.get(conversationId);
    if (!conversation) throw notFound(sm('conversationNotFound'));
    const a = await this.#requireDirect(userId, conversation.channelId);
    if (!a.member) throw forbidden(sm('notParticipantConversation'));
    const people = await this.#chat.getChannelUserIds(conversation.channelId);
    if (people.length !== 1 || people[0] !== userId) throw forbidden(sm('conversationDeleteOnlyAlone'));
    const agents = this.#ctx.services.optional('agents');
    // first: refuses while a run is not finished, before anything is deleted
    const { runs } = (await agents?.eraseConversationRuns?.({ orgId: a.channel.orgId, conversationId })) ?? { runs: 0 };
    const removed = await this.#db.begin(async (tx) => {
      // new messages of the tab touch this row: they wait for the delete (or it waits for them)
      const [row] = await tx`SELECT id FROM chat_conversations WHERE id = ${conversationId} FOR UPDATE`;
      if (!row) return null;
      const scope = () => tx`
        SELECT id FROM chat_messages WHERE conversation_id = ${conversationId}
        UNION SELECT r.id FROM chat_messages r JOIN chat_messages root ON root.id = r.thread_id WHERE root.conversation_id = ${conversationId}`;
      const files = await tx<{ sha256: string }[]>`SELECT sha256 FROM chat_attachments WHERE message_id IN (${scope()})`;
      await tx`DELETE FROM chat_decisions WHERE message_id IN (${scope()})`;
      const messages = await tx`DELETE FROM chat_messages WHERE id IN (${scope()})`;
      await tx`DELETE FROM chat_conversations WHERE id = ${conversationId}`;
      return { shas: files.map((f) => f.sha256), messages: messages.count };
    });
    if (!removed) throw notFound(sm('conversationNotFound'));
    await this.#chat.attachments.removeBlobsIfUnreferenced(removed.shas);
    await this.#ctx.audit({
      orgId: a.channel.orgId,
      actor: { kind: 'user', id: userId },
      action: 'chat.conversation.delete',
      target: `conversation:${conversationId}`,
      data: { channelId: conversation.channelId, messages: removed.messages, attachments: removed.shas.length, runs },
    });
    await this.#ctx.bus.emit('chat.conversation.deleted', { channelId: conversation.channelId, conversationId }, { audience: this.#chat.audience(a.channel) });
  }

  /**
   * PLQ-436: a new tab in the person's DM with the agent holding a Claude Code CLI conversation
   * from their device. The messages are copied as they were (user → the person, assistant → the
   * agent) without mentions, notifications or agent runs; the tab is read-only until "Continue in
   * Hive5".
   */
  async importClaude(input: { orgId: Id; userId: Id; agentId: Id; deviceId: Id; transcript: ClaudeCliTranscript }): Promise<{ channelId: Id; conversationId: Id; imported: number }> {
    const agent = await this.#ctx.services
      .optional('agents')
      ?.getAgent(input.agentId)
      .catch(() => null);
    if (!agent || agent.orgId !== input.orgId) throw notFound(sm('agentNotFound'));
    const { channelId } = await this.#chat.ensureDirectChannel({
      orgId: input.orgId,
      members: [
        { kind: 'user', id: input.userId },
        { kind: 'agent', id: input.agentId },
      ],
      createdBy: input.userId,
    });
    const a = await this.#requireDirect(input.userId, channelId);
    if (!a.member || !a.canWrite) throw forbidden(sm('notParticipantConversation'));
    const { session, messages, truncated } = input.transcript;
    const meta: ChatConversationImport = {
      source: 'claude_code',
      deviceId: input.deviceId,
      sessionId: session.id,
      title: session.title,
      projectPath: session.projectPath,
      gitBranch: session.gitBranch,
      importedBy: input.userId,
      importedAt: new Date().toISOString(),
      messageCount: session.messageCount,
      imported: messages.length,
      truncated,
      continuedAt: null,
    };
    const title = cleanTitle(session.title ?? '') || 'Conversation with Claude Code';
    const times = importedTimes(messages.map((m) => m.at));
    const row = await this.#db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`chat-conversations:${channelId}`}))`;
      const [count] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM chat_conversations WHERE channel_id = ${channelId}`;
      if ((count?.n ?? 0) >= MAX_CONVERSATIONS_PER_CHANNEL) throw badRequest(sm('conversationAlreadyTabsArchivedOnesCount', { MAX_CONVERSATIONS_PER_CHANNEL }));
      const [created] = await tx.unsafe<ConversationRow[]>(
        `INSERT INTO chat_conversations (org_id, channel_id, title, title_source, created_by, last_message_at, import_meta) VALUES ($1, $2, $3, 'manual', $4, $5, $6)
         RETURNING id, channel_id, title, title_source, created_by, created_at, last_message_at, archived_at, import_meta`,
        [input.orgId, channelId, title, input.userId, times.at(-1) ?? null, tx.json(meta as never)],
      );
      for (const [i, m] of messages.entries()) {
        const author = m.role === 'user' ? { kind: 'user', id: input.userId } : { kind: 'agent', id: input.agentId };
        const body = m.text.length > MAX_IMPORTED_BODY ? `${m.text.slice(0, MAX_IMPORTED_BODY)}…` : m.text;
        await tx`
          INSERT INTO chat_messages (org_id, channel_id, author_kind, author_id, body, mentions, metadata, conversation_id, created_at)
          VALUES (${input.orgId}, ${channelId}, ${author.kind}, ${author.id}, ${body}, ${tx.json([] as never)},
                  ${tx.json({ imported: { source: 'claude_code', at: m.at } } as never)}, ${created!.id}, ${times[i]!})`;
      }
      await tx`INSERT INTO chat_conversation_members (conversation_id, user_id, last_read_at) VALUES (${created!.id}, ${input.userId}, now())`;
      return created!;
    });
    const conversation = toConversation(row);
    await this.#ctx.audit({
      orgId: input.orgId,
      actor: { kind: 'user', id: input.userId },
      action: 'chat.conversation.import',
      target: `conversation:${conversation.id}`,
      data: { source: 'claude_code', deviceId: input.deviceId, sessionId: session.id, messages: messages.length },
    });
    await this.#ctx.bus.emit('chat.conversation.created', { conversation }, { audience: this.#chat.audience(a.channel) });
    return { channelId, conversationId: conversation.id, imported: messages.length };
  }

  /** "Continue in Hive5": the importer lets new messages of an imported tab resume the Claude session. */
  async continueImport(userId: Id, conversationId: Id): Promise<ChatConversationSummary> {
    const conversation = await this.get(conversationId);
    if (!conversation) throw notFound(sm('conversationNotFound'));
    const a = await this.#requireDirect(userId, conversation.channelId);
    if (!conversation.import) throw badRequest(sm('conversationNotImported'));
    if (conversation.import.importedBy !== userId || !a.member) throw forbidden(sm('onlyPersonWhoImportedConversationContinue'));
    if (!a.canWrite || conversation.archivedAt) throw forbidden(sm('conversationArchived'));
    if (!conversation.import.continuedAt) {
      await this.#db`
        UPDATE chat_conversations SET import_meta = jsonb_set(import_meta, '{continuedAt}', to_jsonb(${new Date().toISOString()}::text))
        WHERE id = ${conversationId} AND import_meta ->> 'continuedAt' IS NULL`;
      const updated = (await this.get(conversationId))!;
      await this.#ctx.bus.emit('chat.conversation.updated', { conversation: updated }, { audience: this.#chat.audience(a.channel) });
    }
    return this.summary(userId, conversationId);
  }

  async #firstMessageTitle(conversationId: Id): Promise<string> {
    const [first] = await this.#db<{ body: string }[]>`
      SELECT body FROM chat_messages WHERE conversation_id = ${conversationId} AND author_kind = 'user' AND thread_id IS NULL AND deleted_at IS NULL
      ORDER BY created_at LIMIT 1`;
    return first ? autoTitle(first.body) : '';
  }

  /** Read position of my tab (`POST /channels/:id/read {conversationId}`). */
  async markRead(userId: Id, conversationId: Id, at: string | null, db: Queryable = this.#db): Promise<void> {
    await db`
      INSERT INTO chat_conversation_members (conversation_id, user_id, last_read_at) VALUES (${conversationId}, ${userId}, coalesce(${at}::timestamptz, now()))
      ON CONFLICT (conversation_id, user_id) DO UPDATE
        SET last_read_at = GREATEST(coalesce(chat_conversation_members.last_read_at, '-infinity'), EXCLUDED.last_read_at)`;
  }

  /**
   * Bookkeeping of a new message in a tab (inside the message transaction): activity time, the
   * tab reopens for everyone who closed it, the author has read it, and the first message of a
   * person names an untitled tab. Returns the conversation when its shared fields changed.
   */
  async onMessage(
    tx: Queryable,
    input: { conversationId: Id; authorUserId: Id | null; body: string; createdAt: string; topLevel: boolean; placeholder: boolean },
  ): Promise<{ changed: ChatConversation | null; reopenedFor: Id[] }> {
    if (input.placeholder) return { changed: null, reopenedFor: [] };
    let changed = false;
    await tx`UPDATE chat_conversations SET last_message_at = GREATEST(coalesce(last_message_at, '-infinity'), ${input.createdAt}::timestamptz) WHERE id = ${input.conversationId}`;
    const reopened = await tx<{ userId: Id }[]>`
      UPDATE chat_conversation_members SET hidden_at = NULL WHERE conversation_id = ${input.conversationId} AND hidden_at IS NOT NULL RETURNING user_id`;
    if (input.authorUserId) {
      await this.markRead(input.authorUserId, input.conversationId, input.createdAt, tx);
      if (input.topLevel) {
        const title = autoTitle(input.body);
        if (title) {
          const res = await tx`UPDATE chat_conversations SET title = ${title} WHERE id = ${input.conversationId} AND title_source = 'auto' AND title = ''`;
          changed = res.count > 0;
        }
      }
    }
    const conversation = changed ? await this.get(input.conversationId, tx) : null;
    return { changed: conversation, reopenedFor: reopened.map((r) => r.userId) };
  }
}

/** same cap as a posted message (service MAX_BODY) */
const MAX_IMPORTED_BODY = 20_000;

/**
 * Creation times of imported messages: the original ones while they move forward (a message
 * without a usable time, or one older than the message before it, gets the previous time + 1 ms;
 * the first one without a time: now), so the history keeps its order.
 */
export function importedTimes(at: readonly (string | null)[], now: Date = new Date()): string[] {
  const out: string[] = [];
  let prev: number | null = null;
  for (const raw of at) {
    const t = raw ? Date.parse(raw) : Number.NaN;
    const next: number = Number.isFinite(t) && (prev === null || t > prev) ? t : prev === null ? now.getTime() : prev + 1;
    out.push(new Date(next).toISOString());
    prev = next;
  }
  return out;
}

function cleanTitle(input: string): string {
  return input.replace(/\s+/g, ' ').trim().slice(0, MAX_CONVERSATION_TITLE);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuidLike(v: string): boolean {
  return UUID_RE.test(v);
}
