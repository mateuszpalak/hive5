import multipart from '@fastify/multipart';
import { addEvidenceFieldsSchema, EVIDENCE_FILE_MAX_BYTES, EVIDENCE_NOTE_MAX, INLINE_IMAGE_MIME_TYPES, runCommandChecksBodySchema } from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { badRequest, contentDisposition, HttpError, notFound, parseRange, parseRequest, requirePersonInApp, RequestValidationError, routeParams, SANDBOXED_FILE_CSP, sm } from '../../../sdk.ts';
import { addPersonEvidence, assertCanAddEvidence } from '../evidence/add.ts';
import { runEvidenceCommands } from '../evidence/commands.ts';
import { EVIDENCE_FILES_NS, storeEvidenceFile, type StoredFile } from '../evidence/files.ts';
import { getEvidenceFile } from '../evidence/store.ts';
import { runParams, uuid, type WorkflowRoutes } from './context.ts';

const MAX_NOTE_BYTES = EVIDENCE_NOTE_MAX * 4;
const fileParams = z.object({ runId: uuid, fileId: uuid });
const INLINE: ReadonlySet<string> = new Set([...INLINE_IMAGE_MIME_TYPES, 'video/mp4', 'video/webm']);

async function readForm(
  req: FastifyRequest,
  store: (file: { name: string; source: AsyncIterable<Uint8Array> }) => Promise<StoredFile>,
): Promise<{ fields: Record<string, unknown>; file: StoredFile | null }> {
  if (!req.isMultipart()) throw badRequest(sm('sendFileMultipartFormDataField'));
  const fields: Record<string, unknown> = {};
  let file: StoredFile | null = null;
  try {
    for await (const part of req.parts()) {
      if (part.type === 'field') {
        if (typeof part.value === 'string' && part.value !== '') fields[part.fieldname] = part.value;
        continue;
      }
      if (part.fieldname !== 'file' || file) {
        part.file.resume();
        throw badRequest(sm('oneFilePerRequest'));
      }
      file = await store({ name: part.filename || 'file', source: part.file });
    }
  } catch (err) {
    if (err instanceof HttpError || err instanceof RequestValidationError) throw err;
    const status = err instanceof Error && 'statusCode' in err ? err.statusCode : null;
    if (status === 413) throw new HttpError(413, 'file_too_large', sm('fileTooLarge'));
    if (typeof status === 'number' && status < 500) throw badRequest(sm('invalidFormDataMultipart'));
    throw err;
  }
  return { fields, file };
}

export function registerEvidenceRoutes(rt: WorkflowRoutes): void {
  const { ctx, mod, member, loadParticipantRun } = rt;
  const { app, auth } = ctx;

  void app.register(multipart, { limits: { fileSize: EVIDENCE_FILE_MAX_BYTES + 1, files: 1, fields: 8, fieldSize: MAX_NOTE_BYTES, parts: 9 } });

  app.get('/runs/:runId/evidence', member, async (req) => {
    const { runId } = routeParams(req, runParams);
    return { pack: await mod.engine.evidencePack(await loadParticipantRun(req, runId), auth.user(req).id) };
  });

  app.post('/runs/:runId/evidence', { ...member, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { runId } = routeParams(req, runParams);
    const user = requirePersonInApp(auth.user(req));
    const run = await loadParticipantRun(req, runId);
    const graph = await mod.engine.graphFor(run.workflowId, run.workflowVersion);
    assertCanAddEvidence(run, graph);
    const form = await readForm(req, (file) => storeEvidenceFile(ctx, runId, file));
    const fields = parseRequest(addEvidenceFieldsSchema, { versionId: null, ...form.fields });
    await addPersonEvidence(ctx, { run, graph, userId: user.id, fields, file: form.file });
    reply.code(201);
    return { pack: await mod.engine.evidencePack(run, user.id) };
  });

  app.post('/runs/:runId/evidence/commands', { ...member, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { runId } = routeParams(req, runParams);
    const user = requirePersonInApp(auth.user(req));
    const run = await loadParticipantRun(req, runId);
    const graph = await mod.engine.graphFor(run.workflowId, run.workflowVersion);
    const { versionId } = parseRequest(runCommandChecksBodySchema, req.body);
    await runEvidenceCommands(ctx, { run, graph, user: { id: user.id, name: user.name }, versionId });
    reply.code(202);
    return { pack: await mod.engine.evidencePack(run, user.id) };
  });

  app.get('/runs/:runId/evidence/files/:fileId', member, async (req, reply) => {
    const { runId, fileId } = routeParams(req, fileParams);
    await loadParticipantRun(req, runId);
    const file = await getEvidenceFile(ctx.db, runId, fileId);
    if (!file) throw notFound(sm('fileNotFound'));
    const { files } = ctx.services;
    const size = await files.size(EVIDENCE_FILES_NS, file.sha256);
    if (size === null) throw new HttpError(410, 'gone', sm('fileNoLongerAvailable'));
    reply.header('x-content-type-options', 'nosniff');
    reply.header('content-security-policy', SANDBOXED_FILE_CSP);
    reply.header('cache-control', 'private, no-store');
    reply.header('vary', 'cookie, authorization');
    reply.header('accept-ranges', 'bytes');
    reply.header('content-type', file.mimeType === 'text/plain' ? 'text/plain; charset=utf-8' : file.mimeType);
    reply.header('content-disposition', contentDisposition(INLINE.has(file.mimeType) ? 'inline' : 'attachment', file.name));
    const range = parseRange(req.headers.range, size);
    if (range === 'invalid') {
      reply.header('content-range', `bytes */${size}`);
      throw new HttpError(416, 'range_not_satisfiable', sm('invalidRange'));
    }
    if (!range) {
      reply.header('content-length', String(size));
      return reply.send(files.open(EVIDENCE_FILES_NS, file.sha256));
    }
    reply.code(206);
    reply.header('content-range', `bytes ${range.start}-${range.end}/${size}`);
    reply.header('content-length', String(range.end - range.start + 1));
    return reply.send(files.open(EVIDENCE_FILES_NS, file.sha256, range));
  });
}
