import { z } from 'zod';
import type { Attachment, Id, IsoDate } from './domain.ts';
import type { RunAttachment } from './runners.ts';

/**
 * Chat attachments (v2). Upload first, then reference the ids in the message:
 *
 *   POST /api/chat/attachments            multipart/form-data, field `file` (+ `channelId`)
 *        → 201 { attachment: Attachment }  (stored, not yet visible to anyone but the uploader)
 *   POST /api/chat/channels/:id/messages  { body, attachmentIds: [...] }
 *   GET  /api/chat/attachments/:id/:name  download (channel read permission; `?thumb=1` preview)
 *
 * Unreferenced uploads are garbage-collected after ATTACHMENT_ORPHAN_TTL_MS. Agents receive the
 * attachments of the message that triggered them (`AgentRunContext.attachments` /
 * `RunnerJob.attachments`).
 */
export const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
export const ATTACHMENTS_PER_MESSAGE_MAX = 10;
export const ATTACHMENT_ORPHAN_TTL_MS = 24 * 3600 * 1000;
/** images up to this size are given to Claude inline (base64 image blocks) */
export const ATTACHMENT_INLINE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const INLINE_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

/** Content types that must never be served inline (downloaded with Content-Disposition: attachment). */
export const ATTACHMENT_FORCE_DOWNLOAD_MIME_RE = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|application\/javascript|text\/javascript)/i;

export function isInlineImage(a: Pick<Attachment, 'mimeType' | 'size'>): boolean {
  return (INLINE_IMAGE_MIME_TYPES as readonly string[]).includes(a.mimeType) && a.size <= ATTACHMENT_INLINE_IMAGE_MAX_BYTES;
}

/** Safe file name for storage and Content-Disposition (no path separators / control chars). */
// eslint-disable-next-line no-control-regex -- control characters are exactly what the name must lose
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f"<>|:*?]/g;

export function sanitizeAttachmentName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(UNSAFE_NAME_CHARS, '_').replace(/^\.+/, '').trim().slice(0, 200);
  return cleaned || 'plik';
}

export const uploadAttachmentFieldsSchema = z.object({
  /** channel the file is meant for (permission check happens again when the message is posted) */
  channelId: z.string().uuid().optional(),
});

/** Extra fields of the post-message body (merged into the chat module's schema). */
export const messageAttachmentsBodySchema = z.object({
  attachmentIds: z.array(z.string().uuid()).max(ATTACHMENTS_PER_MESSAGE_MAX).default([]),
});

export interface UploadAttachmentResponse {
  attachment: Attachment;
}

/** Server-side record of a stored file (chat module internal + other modules via services). */
export interface StoredAttachment extends Attachment {
  orgId: Id;
  uploadedBy: Id;
  /** null until posted in a message */
  channelId: Id | null;
  messageId: Id | null;
  createdAt: IsoDate;
}

// ---------------------------------------------------------------------------------------------
// files service (implemented by the files module; storage methods are server-only, see
// apps/server/src/modules/files/types.ts)
// ---------------------------------------------------------------------------------------------

export interface FilesLimits {
  /** max upload size (HIVE_ATTACHMENT_MAX_BYTES) */
  maxBytes: number;
  perMessage: number;
  /** lifetime of signed download links (HIVE_ATTACHMENT_URL_TTL_S) */
  signedUrlTtlSeconds: number;
}

export interface RunInputImage {
  id: Id;
  name: string;
  mediaType: string;
  dataBase64: string;
}

export interface RunInputFile {
  id: Id;
  name: string;
  mimeType: string;
  size: number;
  /** absolute path on this machine */
  path: string;
  /** path relative to the workspace (what the prompt shows) */
  relativePath: string;
}

/** Agent run input built from attachments (text inlined, images as image blocks, files in the workspace). */
export interface RunInput {
  /** markdown appended to the prompt ('' when there is nothing to say) */
  promptSuffix: string;
  /** inlined text attachments (ids) */
  inlined: Id[];
  images: RunInputImage[];
  files: RunInputFile[];
  skipped: { id: Id; name: string; reason: 'not_found' | 'no_workspace' }[];
  /** `textOnly`: attachments left for the runner (images, binaries, text over budget) */
  deferred: { id: Id; name: string }[];
}

export interface PrepareRunInputOptions {
  attachments: Attachment[];
  runId: string;
  /** workspace of the run; without it non-inlinable files are only named */
  workspaceDir?: string | null;
  /** provider accepts image blocks (Claude does); otherwise images are saved as files */
  supportsImages?: boolean;
  /** inline text files into the prompt (default true) */
  inlineText?: boolean;
  /** attachments already handled elsewhere (e.g. inlined by the chat prompt) */
  skipIds?: Id[];
  /**
   * only inline text files; everything else is returned in `deferred` (and named in the prompt)
   * for the agents module/runner to materialize — used by chat, which has no workspace
   */
  textOnly?: boolean;
}

export interface FilesService {
  limits(): FilesLimits;
  /** `<path>?exp&sig` valid for `ttlSeconds` (default: limits().signedUrlTtlSeconds) */
  signUrl(path: string, opts?: { ttlSeconds?: number }): { url: string; expiresAt: string };
  verifyUrl(path: string, query: { exp?: unknown; sig?: unknown; scope?: unknown }): boolean;
  /**
   * Agent run input from chat attachments (text inlined, images as image input when supported,
   * other files written to `<workspaceDir>/.hive/attachments/<runId>/`). Reads the bytes through
   * `chat.readAttachment` — call it only for attachments the acting user may read.
   */
  prepareRunInput(opts: PrepareRunInputOptions): Promise<RunInput>;
  /** `RunnerJob.attachments` for device runners: signed download URLs (default TTL 1 h) */
  toRunAttachments(attachments: Attachment[], opts?: { ttlSeconds?: number }): RunAttachment[];
}
