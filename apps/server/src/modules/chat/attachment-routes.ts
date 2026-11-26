import { createReadStream } from 'node:fs';
import multipart from '@fastify/multipart';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ATTACHMENT_FORCE_DOWNLOAD_MIME_RE, ATTACHMENTS_PER_MESSAGE_MAX, uploadAttachmentFieldsSchema, type Attachment } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, HttpError, notFound, unauthorized } from '../../sdk.ts';
import { CHAT_FILES_NS, type AttachmentRow, type ChatAttachments } from './attachments.ts';

const uuid = z.string().uuid();
/** hard cap for the multipart parser; the configurable limit is enforced while streaming */
const MULTIPART_FILE_CAP = 1024 * 1024 * 1024 + 1;

/** MIME types shown inline in the browser (everything else is a download). */
const INLINE_RE = /^(image\/(png|jpeg|gif|webp|avif|bmp)|application\/pdf|text\/plain|text\/markdown|text\/csv|video\/(mp4|webm|quicktime)|audio\/)/;

const listQuery = z.object({
  q: z.string().max(200).optional(),
  channelId: uuid.optional(),
  kind: z.enum(['image', 'media', 'document', 'other']).optional(),
  before: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const downloadQuery = z.object({
  thumb: z.enum(['0', '1']).optional(),
  download: z.enum(['0', '1']).optional(),
});

/** RFC 6266 / 5987 Content-Disposition with an ASCII fallback. */
export function contentDisposition(kind: 'inline' | 'attachment', name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'plik';
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/** Single `bytes=` range → [start, end] inclusive; null = whole file; 'invalid' = 416. */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | 'invalid' {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null; // multi-range / unknown units: send everything
  let start: number;
  let end: number;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (suffix === 0) return 'invalid';
    start = Math.max(size - suffix, 0);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return 'invalid';
  return { start, end };
}

export async function registerAttachmentRoutes(ctx: ModuleContext, attachments: ChatAttachments): Promise<void> {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };

  await app.register(multipart, { limits: { fileSize: MULTIPART_FILE_CAP, files: 1, fields: 5, fieldSize: 1024, parts: 8 } });

  app.get('/attachments/config', member, async () => {
    const limits = attachments.limits();
    return { maxBytes: limits.maxBytes, perMessage: Math.min(limits.perMessage, ATTACHMENTS_PER_MESSAGE_MAX) };
  });

  // ---- upload: multipart/form-data, field `file` (+ `channelId` as field before it or ?channelId=)
  app.post('/attachments', { ...member, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    if (!req.isMultipart()) throw badRequest('Wyślij plik jako multipart/form-data (pole „file”)');
    const query = uploadAttachmentFieldsSchema.parse(req.query ?? {});
    let channelId: string | null = query.channelId ?? null;
    let attachment: Attachment | null = null;
    try {
      for await (const part of req.parts()) {
        if (part.type === 'field') {
          if (part.fieldname === 'channelId' && typeof part.value === 'string' && part.value) channelId = uuid.parse(part.value);
          continue;
        }
        if (part.fieldname !== 'file' || attachment) {
          part.file.resume();
          if (attachment) throw badRequest('Jeden plik na żądanie');
          continue;
        }
        await attachments.assertCanUpload(user.id, org.id, channelId);
        attachment = await attachments.upload({ userId: user.id, orgId: org.id, channelId, name: part.filename || 'plik', source: part.file });
      }
    } catch (err) {
      if (err instanceof HttpError || err instanceof z.ZodError) throw err;
      // busboy / @fastify/multipart parse errors (malformed body, limits)
      const e = err as { statusCode?: number; message?: string };
      if (e.statusCode === 413) throw new HttpError(413, 'file_too_large', 'Plik jest za duży');
      if ((e.statusCode && e.statusCode < 500) || /multipart|boundary|part/i.test(e.message ?? '')) throw badRequest('Nieprawidłowe dane formularza (multipart)');
      throw err;
    }
    if (!attachment) throw badRequest('Brak pliku w żądaniu (pole „file”)');
    reply.code(201);
    return { attachment };
  });

  app.delete('/attachments/:id', member, async (req, reply) => {
    const user = auth.user(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    await attachments.discard(user.id, id);
    reply.code(204);
  });

  // ---- files browser
  app.get('/attachments', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const q = listQuery.parse(req.query);
    return attachments.list(user.id, org.id, {
      ...(q.q ? { query: q.q } : {}),
      ...(q.channelId ? { channelId: q.channelId } : {}),
      ...(q.kind ? { kind: q.kind } : {}),
      ...(q.before ? { before: q.before } : {}),
      ...(q.limit ? { limit: q.limit } : {}),
    });
  });

  // ---- signed short-lived link (desktop: open in the system browser, share with a runner …)
  app.post('/attachments/:id/link', member, async (req) => {
    const user = auth.user(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { download, thumb } = z.object({ download: z.boolean().default(false), thumb: z.boolean().default(false) }).parse(req.body ?? {});
    const row = await attachments.forDownload(id, user.id);
    if (thumb && !row.hasThumbnail) throw notFound('Brak podglądu');
    const path = `/api/chat/attachments/${row.id}/${encodeURIComponent(row.name)}`;
    const signed = attachments.files.signUrl(path);
    const extra = download ? '&download=1' : thumb ? '&thumb=1' : '';
    return { url: new URL(`${signed.url}${extra}`, ctx.config.baseUrl).toString(), expiresAt: signed.expiresAt };
  });

  // ---- download (session/bearer + channel read permission, or a valid signature)
  app.get('/attachments/:id/:name', async (req, reply) => {
    const { id } = z.object({ id: uuid, name: z.string() }).parse(req.params);
    const q = downloadQuery.parse(req.query ?? {});
    const rawPath = req.url.split('?')[0] ?? '';
    const signed = attachments.files.verifyUrl(rawPath, req.query as Record<string, unknown>);
    if (!signed && !req.user) throw unauthorized();
    const row = await attachments.forDownload(id, signed ? null : req.user!.id);
    return serve(req, reply, row, { thumb: q.thumb === '1', download: q.download === '1', signed });
  });

  async function serve(req: FastifyRequest, reply: FastifyReply, row: AttachmentRow, opts: { thumb: boolean; download: boolean; signed: boolean }) {
    const files = attachments.files;
    reply.header('x-content-type-options', 'nosniff');
    // a sandboxed CSP also blocks the browser's built-in PDF viewer — PDFs are not web content
    if (opts.thumb || row.mimeType !== 'application/pdf')
      reply.header('content-security-policy', "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox");
    reply.header('cache-control', opts.signed ? 'private, max-age=60' : 'private, max-age=300');
    reply.header('vary', 'cookie, authorization');

    if (opts.thumb) {
      if (!row.hasThumbnail) throw notFound('Brak podglądu');
      const thumb = await files.thumbnail(CHAT_FILES_NS, row.sha256);
      if (!thumb) throw notFound('Brak podglądu');
      const etag = `"${row.sha256}-t"`;
      reply.header('etag', etag);
      if (req.headers['if-none-match'] === etag) return reply.code(304).send();
      reply.header('content-type', 'image/webp');
      reply.header('content-disposition', contentDisposition('inline', `${row.name}.webp`));
      return reply.send(createReadStream(thumb));
    }

    const size = await files.size(CHAT_FILES_NS, row.sha256);
    if (size === null) throw new HttpError(410, 'gone', 'Plik nie jest już dostępny');
    const etag = `"${row.sha256}"`;
    reply.header('etag', etag);
    reply.header('accept-ranges', 'bytes');
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();

    const forced = ATTACHMENT_FORCE_DOWNLOAD_MIME_RE.test(row.mimeType);
    const inline = !opts.download && !forced && INLINE_RE.test(row.mimeType);
    // dangerous types are never labelled as what they are (no rendering even if nosniff is ignored)
    const type = forced ? 'application/octet-stream' : row.mimeType.startsWith('text/') ? `${row.mimeType}; charset=utf-8` : row.mimeType;
    reply.header('content-type', type);
    reply.header('content-disposition', contentDisposition(inline ? 'inline' : 'attachment', row.name));

    const range = parseRange(typeof req.headers.range === 'string' ? req.headers.range : undefined, size);
    if (range === 'invalid') {
      reply.header('content-range', `bytes */${size}`);
      throw new HttpError(416, 'range_not_satisfiable', 'Nieprawidłowy zakres');
    }
    if (range) {
      reply.code(206);
      reply.header('content-range', `bytes ${range.start}-${range.end}/${size}`);
      reply.header('content-length', String(range.end - range.start + 1));
      return reply.send(files.open(CHAT_FILES_NS, row.sha256, range));
    }
    reply.header('content-length', String(size));
    return reply.send(files.open(CHAT_FILES_NS, row.sha256));
  }
}
