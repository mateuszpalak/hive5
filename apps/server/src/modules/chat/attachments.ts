import {
  ATTACHMENT_ORPHAN_TTL_MS,
  ATTACHMENTS_PER_MESSAGE_MAX,
  sanitizeAttachmentName,
  type Attachment,
  type ChannelKind,
  type Id,
  type StoredAttachment,
} from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../sdk.ts';
import { badRequest, forbidden, HttpError, notFound } from '../../sdk.ts';
import type { Chat } from './service.ts';
import type { AttachmentKind, AttachmentListItem } from './types.ts';

/** Blob namespace of chat uploads in the files service. */
export const CHAT_FILES_NS = 'chat';
/** uploads not yet posted, per user (spam / disk guard) */
export const MAX_PENDING_UPLOADS = 50;
/** a blob re-uploaded more recently than this survives the deletion of an older reference */
const REMOVE_MIN_AGE_MS = 60_000;
const SWEEP_MIN_AGE_MS = 3600_000;

const ATTACHMENT_COLS = `a.id, a.org_id, a.uploaded_by, a.channel_id, a.message_id, a.name, a.mime_type, a.size::float8 AS size, a.sha256,
  a.width, a.height, a.has_thumbnail, a.position, a.created_at, a.posted_at, a.deleted_at`;

export interface AttachmentRow {
  id: Id;
  orgId: Id;
  uploadedBy: Id;
  channelId: Id | null;
  messageId: Id | null;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  width: number | null;
  height: number | null;
  hasThumbnail: boolean;
  position: number;
  createdAt: string;
  postedAt: string | null;
  deletedAt: string | null;
}

export function attachmentUrl(id: Id, name: string): string {
  return `/api/chat/attachments/${id}/${encodeURIComponent(name)}`;
}

export function toAttachment(r: Pick<AttachmentRow, 'id' | 'name' | 'mimeType' | 'size' | 'sha256' | 'width' | 'height' | 'hasThumbnail'>): Attachment {
  const url = attachmentUrl(r.id, r.name);
  return {
    id: r.id,
    name: r.name,
    mimeType: r.mimeType,
    size: Number(r.size),
    url,
    sha256: r.sha256,
    width: r.width,
    height: r.height,
    thumbnailUrl: r.hasThumbnail ? `${url}?thumb=1` : null,
  };
}

function toStored(r: AttachmentRow): StoredAttachment {
  return { ...toAttachment(r), orgId: r.orgId, uploadedBy: r.uploadedBy, channelId: r.channelId, messageId: r.messageId, createdAt: r.createdAt };
}

export function attachmentKind(mimeType: string): AttachmentKind {
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('video/') || mimeType.startsWith('audio/')) return 'media';
  if (
    mimeType.startsWith('text/') ||
    mimeType === 'application/pdf' ||
    mimeType === 'application/json' ||
    mimeType === 'application/rtf' ||
    mimeType.includes('officedocument') ||
    mimeType.includes('opendocument') ||
    mimeType === 'application/msword' ||
    mimeType === 'application/vnd.ms-excel' ||
    mimeType === 'application/vnd.ms-powerpoint'
  )
    return 'document';
  return 'other';
}

const KIND_SQL: Record<AttachmentKind, string> = {
  image: `a.mime_type LIKE 'image/%'`,
  media: `(a.mime_type LIKE 'video/%' OR a.mime_type LIKE 'audio/%')`,
  document: `(a.mime_type LIKE 'text/%' OR a.mime_type IN ('application/pdf', 'application/json', 'application/rtf', 'application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint')
             OR a.mime_type LIKE '%officedocument%' OR a.mime_type LIKE '%opendocument%')`,
  other: `NOT (a.mime_type LIKE 'image/%' OR a.mime_type LIKE 'video/%' OR a.mime_type LIKE 'audio/%' OR a.mime_type LIKE 'text/%'
             OR a.mime_type IN ('application/pdf', 'application/json', 'application/rtf', 'application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint')
             OR a.mime_type LIKE '%officedocument%' OR a.mime_type LIKE '%opendocument%')`,
};

/**
 * Chat attachments: records + permissions (the bytes are in the files service). Access to a
 * posted file is exactly access to its channel; an unposted upload is visible to its uploader only;
 * deleting the message revokes access and removes unreferenced bytes.
 */
export class ChatAttachments {
  readonly #ctx: ModuleContext;
  readonly #chat: Chat;

  constructor(ctx: ModuleContext, chat: Chat) {
    this.#ctx = ctx;
    this.#chat = chat;
  }

  get files() {
    return this.#ctx.services.files;
  }

  limits() {
    return this.files.limits();
  }

  // ---- upload ---------------------------------------------------------------------------------

  async assertCanUpload(userId: Id, orgId: Id, channelId: Id | null): Promise<void> {
    if (channelId) {
      const access = await this.#chat.requireRead(userId, channelId);
      if (access.channel.orgId !== orgId) throw notFound('Nie znaleziono kanału');
      if (!access.canWrite) throw forbidden(access.channel.archivedAt ? 'Kanał jest zarchiwizowany' : 'Nie możesz pisać w tym kanale');
    }
    const [row] = await this.#chat.db<{ n: number }[]>`
      SELECT count(*)::int AS n FROM chat_attachments
      WHERE uploaded_by = ${userId} AND message_id IS NULL AND deleted_at IS NULL`;
    if ((row?.n ?? 0) >= MAX_PENDING_UPLOADS) throw new HttpError(429, 'too_many_uploads', 'Za dużo niewysłanych plików — wyślij lub usuń poprzednie');
  }

  /** Stream one uploaded file into storage and record it as a pending upload of `userId`. */
  async upload(input: { userId: Id; orgId: Id; channelId: Id | null; name: string; source: AsyncIterable<Uint8Array> }): Promise<Attachment> {
    const name = sanitizeAttachmentName(input.name);
    const blob = await this.files.write(CHAT_FILES_NS, input.source, { name });
    const thumb = blob.width && blob.height ? await this.files.thumbnail(CHAT_FILES_NS, blob.sha256) : null;
    const [row] = await this.#chat.db<AttachmentRow[]>`
      INSERT INTO chat_attachments (org_id, uploaded_by, channel_id, name, mime_type, size, sha256, width, height, has_thumbnail, content_text)
      VALUES (${input.orgId}, ${input.userId}, ${input.channelId}, ${name}, ${blob.mimeType}, ${blob.size}, ${blob.sha256},
              ${blob.width}, ${blob.height}, ${thumb !== null}, ${blob.textPreview ?? ''})
      RETURNING id, name, mime_type, size::float8 AS size, sha256, width, height, has_thumbnail`;
    return toAttachment(row!);
  }

  /** Remove an upload that was never posted (composer: „usuń”). */
  async discard(userId: Id, id: Id): Promise<void> {
    const [row] = await this.#chat.db<{ sha256: string }[]>`
      UPDATE chat_attachments SET deleted_at = now()
      WHERE id = ${id} AND uploaded_by = ${userId} AND message_id IS NULL AND deleted_at IS NULL
      RETURNING sha256`;
    if (!row) throw notFound('Nie znaleziono pliku');
    await this.#removeUnreferenced([row.sha256]);
  }

  // ---- posting ----------------------------------------------------------------------------------

  /**
   * Attach pending uploads to a new message (inside the message transaction). Every id must be
   * an unposted upload of `uploaderId` in the same org, meant for this channel (or for none).
   */
  async claim(tx: Queryable, input: { ids: Id[]; orgId: Id; channelId: Id; messageId: Id; uploaderId: Id | null }): Promise<Attachment[]> {
    const ids = [...new Set(input.ids)];
    if (ids.length === 0) return [];
    if (ids.length > ATTACHMENTS_PER_MESSAGE_MAX) throw badRequest(`Maksymalnie ${ATTACHMENTS_PER_MESSAGE_MAX} plików w jednej wiadomości`);
    if (!input.uploaderId) throw forbidden('Załączniki może dodać tylko osoba, która je przesłała');
    const rows = await tx.unsafe<AttachmentRow[]>(`SELECT ${ATTACHMENT_COLS} FROM chat_attachments a WHERE a.id = ANY($1::uuid[]) FOR UPDATE`, [ids]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of ids) {
      const r = byId.get(id);
      const ok =
        r &&
        r.orgId === input.orgId &&
        r.uploadedBy === input.uploaderId &&
        r.messageId === null &&
        r.deletedAt === null &&
        (r.channelId === null || r.channelId === input.channelId);
      if (!ok) throw badRequest('Nieprawidłowy lub już wysłany załącznik');
    }
    await tx`
      UPDATE chat_attachments a SET message_id = ${input.messageId}, channel_id = ${input.channelId}, posted_at = clock_timestamp(),
        position = x.pos
      FROM (SELECT * FROM unnest(${ids}::uuid[]) WITH ORDINALITY AS t(id, pos)) x
      WHERE a.id = x.id`;
    return ids.map((id) => toAttachment(byId.get(id)!));
  }

  /** Message deleted: nobody may download its files any more; drop bytes nothing else uses. */
  async revokeForMessage(messageId: Id, db: Queryable = this.#chat.db): Promise<string[]> {
    const rows = await db<{ sha256: string }[]>`
      UPDATE chat_attachments SET deleted_at = now() WHERE message_id = ${messageId} AND deleted_at IS NULL RETURNING sha256`;
    return rows.map((r) => r.sha256);
  }

  async removeBlobsIfUnreferenced(shas: string[]): Promise<void> {
    await this.#removeUnreferenced(shas);
  }

  async #removeUnreferenced(shas: string[]): Promise<void> {
    const unique = [...new Set(shas)];
    if (!unique.length) return;
    const live = await this.#chat.db<{ sha256: string }[]>`
      SELECT DISTINCT sha256 FROM chat_attachments WHERE sha256 = ANY(${unique}::text[]) AND deleted_at IS NULL`;
    const keep = new Set(live.map((r) => r.sha256));
    const files = this.#ctx.services.optional('files');
    if (!files) return;
    for (const sha of unique) {
      if (keep.has(sha)) continue;
      await files.remove(CHAT_FILES_NS, sha, { minAgeMs: REMOVE_MIN_AGE_MS }).catch((err) => this.#ctx.log.warn({ err, sha }, 'blob removal failed'));
    }
  }

  // ---- reading ----------------------------------------------------------------------------------

  async getRow(id: Id): Promise<(AttachmentRow & { messageDeletedAt: string | null }) | null> {
    if (!isUuid(id)) return null;
    const [row] = await this.#chat.db.unsafe<(AttachmentRow & { messageDeletedAt: string | null })[]>(
      `SELECT ${ATTACHMENT_COLS}, m.deleted_at AS message_deleted_at
       FROM chat_attachments a LEFT JOIN chat_messages m ON m.id = a.message_id WHERE a.id = $1`,
      [id],
    );
    return row ?? null;
  }

  /** Live (not deleted) attachment, as the contracts' StoredAttachment. */
  async get(id: Id): Promise<StoredAttachment | null> {
    const row = await this.getRow(id);
    if (!row || row.deletedAt || row.messageDeletedAt) return null;
    return toStored(row);
  }

  async read(id: Id): Promise<{ attachment: StoredAttachment; data: Uint8Array } | null> {
    const row = await this.getRow(id);
    if (!row || row.deletedAt || row.messageDeletedAt) return null;
    const files = this.#ctx.services.optional('files');
    if (!files) return null;
    try {
      return { attachment: toStored(row), data: await files.read(CHAT_FILES_NS, row.sha256) };
    } catch {
      return null;
    }
  }

  /**
   * Row for a download by `userId` (null user = request carries a valid signature). Not found
   * for deleted files and files the user may not see (no existence leak).
   */
  async forDownload(id: Id, userId: Id | null): Promise<AttachmentRow> {
    const row = await this.getRow(id);
    if (!row || row.deletedAt || row.messageDeletedAt) throw notFound('Nie znaleziono pliku');
    if (userId === null) return row;
    if (row.messageId === null) {
      if (row.uploadedBy !== userId) throw notFound('Nie znaleziono pliku');
      return row;
    }
    if (!row.channelId || !(await this.#chat.canRead(userId, row.channelId))) throw notFound('Nie znaleziono pliku');
    return row;
  }

  /** Files of channels the user can read (files browser), newest first. */
  async list(
    userId: Id,
    orgId: Id,
    opts: { query?: string; channelId?: Id; kind?: AttachmentKind; before?: string; limit?: number } = {},
  ): Promise<{ attachments: AttachmentListItem[]; hasMore: boolean }> {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
    const q = (opts.query ?? '').trim();
    const rows = await this.#chat.db.unsafe<(AttachmentRow & { threadId: Id | null; authorKind: 'user' | 'agent' | 'system'; authorId: Id | null; cName: string; cKind: ChannelKind })[]>(
      `SELECT ${ATTACHMENT_COLS}, m.thread_id, m.author_kind, m.author_id, c.name AS c_name, c.kind AS c_kind
       FROM chat_attachments a
       JOIN chat_messages m ON m.id = a.message_id AND m.deleted_at IS NULL
       JOIN chat_channels c ON c.id = a.channel_id
       LEFT JOIN chat_channel_members cm ON cm.channel_id = c.id AND cm.member_kind = 'user' AND cm.member_id = $1
       WHERE a.org_id = $2 AND a.deleted_at IS NULL AND a.message_id IS NOT NULL
         AND (c.kind = 'public' OR cm.member_id IS NOT NULL)
         AND ($3::uuid IS NULL OR a.channel_id = $3::uuid)
         AND ($4::timestamptz IS NULL OR a.posted_at < $4::timestamptz)
         AND ($5::text = '' OR a.search @@ websearch_to_tsquery('hive', $5::text) OR hive_unaccent(a.name) ILIKE hive_unaccent($7::text))
         ${opts.kind ? `AND ${KIND_SQL[opts.kind]}` : ''}
       ORDER BY a.posted_at DESC, a.id
       LIMIT $6`,
      [userId, orgId, opts.channelId ?? null, opts.before ?? null, q.slice(0, 200), limit + 1, likePattern(q.slice(0, 200))],
    );
    const items = rows.slice(0, limit).map((r) => ({
      attachment: toAttachment(r),
      kind: attachmentKind(r.mimeType),
      messageId: r.messageId!,
      threadId: r.threadId,
      channel: { id: r.channelId!, name: r.cName, kind: r.cKind },
      author: r.authorKind === 'system' ? ({ kind: 'system' } as const) : ({ kind: r.authorKind, id: r.authorId ?? '' } as const),
      postedAt: r.postedAt!,
    }));
    return { attachments: items, hasMore: rows.length > limit };
  }

  // ---- garbage collection ----------------------------------------------------------------------

  /** Drop uploads never posted within the TTL and blobs no record points to. */
  async gc(now = Date.now()): Promise<{ orphans: number; blobs: number }> {
    const cutoff = new Date(now - ATTACHMENT_ORPHAN_TTL_MS).toISOString();
    const orphans = await this.#chat.db<{ sha256: string }[]>`
      DELETE FROM chat_attachments WHERE message_id IS NULL AND created_at < ${cutoff}::timestamptz RETURNING sha256`;
    // deleted rows only keep history; their bytes are gone already (or go now)
    const deleted = await this.#chat.db<{ sha256: string }[]>`
      DELETE FROM chat_attachments WHERE deleted_at IS NOT NULL AND deleted_at < ${cutoff}::timestamptz RETURNING sha256`;
    await this.#removeUnreferenced([...orphans, ...deleted].map((r) => r.sha256));
    let blobs = 0;
    const files = this.#ctx.services.optional('files');
    if (files) {
      const stored = await files.list(CHAT_FILES_NS);
      if (stored.length) {
        const known = await this.#chat.db<{ sha256: string }[]>`SELECT DISTINCT sha256 FROM chat_attachments WHERE sha256 = ANY(${stored}::text[]) AND deleted_at IS NULL`;
        const keep = new Set(known.map((r) => r.sha256));
        for (const sha of stored) if (!keep.has(sha) && (await files.remove(CHAT_FILES_NS, sha, { minAgeMs: SWEEP_MIN_AGE_MS }))) blobs++;
      }
    }
    return { orphans: orphans.length, blobs };
  }
}

/** `%q%` with LIKE wildcards in the query escaped (default escape character `\`). */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(v: string): boolean {
  return UUID_RE.test(v);
}
