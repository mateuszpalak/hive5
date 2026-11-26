import { z } from 'zod';
import type { Attachment, Id, IsoDate } from './domain.ts';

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
export function sanitizeAttachmentName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '_').replace(/^\.+/, '').trim().slice(0, 200);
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
