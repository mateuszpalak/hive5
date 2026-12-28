import { EVIDENCE_FILE_MAX_BYTES, EVIDENCE_FILE_MIME_TYPES, EVIDENCE_FILES_PER_RUN_MAX, sanitizeAttachmentName, type Id } from '@hive/contracts';
import { badRequest, conflict, sm, type ModuleContext } from '../../../sdk.ts';
import type { EvidenceFileRow } from './store.ts';
import { countEvidenceFiles, referencedBlobs } from './store.ts';

export const EVIDENCE_FILES_NS = 'workflow-evidence';
const SWEEP_INTERVAL_MS = 6 * 3600_000;
const SWEEP_MIN_AGE_MS = 3600_000;
const ALLOWED: ReadonlySet<string> = new Set(EVIDENCE_FILE_MIME_TYPES);

export type StoredFile = Omit<EvidenceFileRow, 'id'>;

export async function storeEvidenceFile(ctx: ModuleContext, runId: Id, file: { name: string; source: AsyncIterable<Uint8Array> }): Promise<StoredFile> {
  if ((await countEvidenceFiles(ctx.db, runId)) >= EVIDENCE_FILES_PER_RUN_MAX) throw conflict(sm('evidenceTooManyFiles', { max: EVIDENCE_FILES_PER_RUN_MAX }));
  const name = sanitizeAttachmentName(file.name);
  const blob = await ctx.services.files.write(EVIDENCE_FILES_NS, file.source, { name, maxBytes: EVIDENCE_FILE_MAX_BYTES });
  if (!ALLOWED.has(blob.mimeType)) throw badRequest(sm('evidenceFileType'));
  if (blob.size === 0) throw badRequest(sm('evidenceFileEmpty'));
  return { sha256: blob.sha256, name, mimeType: blob.mimeType, size: blob.size };
}

export async function sweepEvidenceFiles(ctx: ModuleContext, minAgeMs = SWEEP_MIN_AGE_MS): Promise<number> {
  const stored = await ctx.services.files.list(EVIDENCE_FILES_NS);
  if (!stored.length) return 0;
  const keep = await referencedBlobs(ctx.db);
  let removed = 0;
  for (const sha of stored) if (!keep.has(sha) && (await ctx.services.files.remove(EVIDENCE_FILES_NS, sha, { minAgeMs }))) removed++;
  return removed;
}

export function startEvidenceFileSweep(ctx: ModuleContext): () => void {
  const timer = setInterval(() => {
    sweepEvidenceFiles(ctx).catch((err: unknown) => ctx.log.warn({ err }, 'evidence file sweep failed'));
  }, SWEEP_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
