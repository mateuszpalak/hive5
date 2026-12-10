import { z } from 'zod';
import type { Attachment } from './chat.ts';
import type { Id, IsoDate } from './primitives.ts';
import type { RunAttachment } from './runner-jobs.ts';

export const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
export const ATTACHMENTS_PER_MESSAGE_MAX = 10;
export const ATTACHMENT_ORPHAN_TTL_MS = 24 * 3600 * 1000;
export const ATTACHMENT_INLINE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const INLINE_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

export const ATTACHMENT_FORCE_DOWNLOAD_MIME_RE = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|application\/javascript|text\/javascript)/i;

export function isInlineImage(a: Pick<Attachment, 'mimeType' | 'size'>): boolean {
  return (INLINE_IMAGE_MIME_TYPES as readonly string[]).includes(a.mimeType) && a.size <= ATTACHMENT_INLINE_IMAGE_MAX_BYTES;
}

// eslint-disable-next-line no-control-regex -- control characters are exactly what the name must lose
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f"<>|:*?]/g;

export function sanitizeAttachmentName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(UNSAFE_NAME_CHARS, '_').replace(/^\.+/, '').trim().slice(0, 200);
  return cleaned || 'file';
}

export const uploadAttachmentFieldsSchema = z.object({
  channelId: z.string().uuid().optional(),
});

export const messageAttachmentsBodySchema = z.object({
  attachmentIds: z.array(z.string().uuid()).max(ATTACHMENTS_PER_MESSAGE_MAX).default([]),
});

export interface UploadAttachmentResponse {
  attachment: Attachment;
}

export interface StoredAttachment extends Attachment {
  orgId: Id;
  uploadedBy: Id;
  channelId: Id | null;
  messageId: Id | null;
  createdAt: IsoDate;
}

export interface FilesLimits {
  maxBytes: number;
  perMessage: number;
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
  path: string;
  relativePath: string;
}

export interface RunInput {
  promptSuffix: string;
  inlined: Id[];
  images: RunInputImage[];
  files: RunInputFile[];
  skipped: { id: Id; name: string; reason: 'not_found' | 'no_workspace' }[];
  deferred: { id: Id; name: string }[];
}

export interface PrepareRunInputOptions {
  attachments: Attachment[];
  runId: string;
  workspaceDir?: string | null;
  supportsImages?: boolean;
  inlineText?: boolean;
  skipIds?: Id[];
  textOnly?: boolean;
}

export interface FilesService {
  limits(): FilesLimits;
  signUrl(path: string, opts?: { ttlSeconds?: number }): { url: string; expiresAt: string };
  verifyUrl(path: string, query: { exp?: unknown; sig?: unknown; scope?: unknown }): boolean;
  prepareRunInput(opts: PrepareRunInputOptions): Promise<RunInput>;
  toRunAttachments(attachments: Attachment[], opts?: { ttlSeconds?: number }): RunAttachment[];
}
