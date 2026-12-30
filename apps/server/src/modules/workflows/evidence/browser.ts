import { Readable } from 'node:stream';
import {
  BROWSER_CHECK_LIMITS,
  clipText,
  type BrowserCheckOutcome,
  type BrowserViewport,
  type DeviceBrowserResult,
  type DeviceRecording,
  type DeviceScreenshot,
  type EvidenceBrowserCheck,
  type Id,
  type RecordBrowserCheckInput,
  type RecordBrowserCheckResult,
  type ResultVersionRef,
} from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import { TERMINAL } from '../engine/core.ts';
import type { WorkflowEngine } from '../engine.ts';
import * as store from '../store.ts';
import { countAgentFiles, insertBrowserCheck, openStepOfAgentRun, removeEarlierCheck, type BrowserCheckRow, type StoredRecording, type StoredScreenshot } from './browser-store.ts';
import { graphCriteriaName } from './config.ts';
import { duplicateIds } from './criteria.ts';
import { EVIDENCE_FILES_NS } from './files.ts';
import { currentCriteria } from './record.ts';
import { insertEvidenceFile } from './store.ts';

export const AGENT_FILES_PER_RUN_MAX = 60;
const MAX_DETAIL = 2000;
const IMAGE_TYPE = 'image/webp';
const VIDEO_TYPE = 'video/webm';

const clean = (text: string): string => text.replaceAll('\u0000', '').toWellFormed();

function cleanPage({ address, title, consoleErrors, failedRequests, stepError }: DeviceBrowserResult['views'][number]): NonNullable<BrowserCheckRow['page']> {
  return {
    address: clean(address),
    title: clean(title),
    consoleErrors: consoleErrors.map(clean),
    failedRequests: failedRequests.map((r) => ({ ...r, method: clean(r.method), url: clean(r.url), error: r.error === null ? null : clean(r.error) })),
    stepError: stepError && { step: stepError.step, message: clean(stepError.message) },
  };
}

interface StoredImage {
  shot: DeviceScreenshot;
  sha256: string;
  size: number;
}

async function storeImages(ctx: ModuleContext, outcome: BrowserCheckOutcome): Promise<StoredImage[]> {
  if (!outcome.ok) return [];
  const images: StoredImage[] = [];
  for (const shot of outcome.screenshots) {
    const bytes = Buffer.from(shot.dataBase64, 'base64');
    if (bytes.length === 0 || bytes.length > BROWSER_CHECK_LIMITS.screenshotBytes) continue;
    const blob = await ctx.services.files.write(EVIDENCE_FILES_NS, Readable.from([bytes]), { name: 'screenshot.webp', maxBytes: BROWSER_CHECK_LIMITS.screenshotBytes });
    if (blob.mimeType === IMAGE_TYPE) images.push({ shot, sha256: blob.sha256, size: blob.size });
  }
  return images;
}

interface StoredVideo {
  film: DeviceRecording;
  sha256: string;
  size: number;
}

async function storeVideos(ctx: ModuleContext, outcome: BrowserCheckOutcome): Promise<Map<BrowserViewport, StoredVideo>> {
  const videos = new Map<BrowserViewport, StoredVideo>();
  for (const film of outcome.ok ? outcome.recordings : []) {
    const blob = await ctx.services.files.write(EVIDENCE_FILES_NS, Readable.from([film.video]), { name: 'recording.webm', maxBytes: BROWSER_CHECK_LIMITS.recordingBytes });
    if (blob.mimeType === VIDEO_TYPE) videos.set(film.viewport, { film, sha256: blob.sha256, size: blob.size });
  }
  return videos;
}

class TooManyFiles extends Error {}

export async function recordBrowserCheck(ctx: ModuleContext, engine: WorkflowEngine, input: RecordBrowserCheckInput): Promise<RecordBrowserCheckResult> {
  const notUsed: RecordBrowserCheckResult = { recorded: false, reason: 'not_used', criteria: [] };
  const before = await store.getRunRow(ctx.db, input.runId);
  if (!before || before.orgId !== input.orgId || TERMINAL.has(before.status) || !(await openStepOfAgentRun(ctx.db, before.id, input.agentRunId))) return notUsed;
  const name = graphCriteriaName(await engine.graphFor(before.workflowId, before.workflowVersion));
  if (!name) return notUsed;
  const criteria = await currentCriteria(ctx.db, before.id, name);
  const ambiguous = new Set(duplicateIds(criteria));
  const id = input.criterionId.trim().toUpperCase();
  const criterion = ambiguous.has(id) ? undefined : criteria.find((c) => c.id === id);
  if (!criterion) return { recorded: false, reason: 'unknown_criterion', criteria: criteria.map((c) => c.id) };

  const [images, videos] = await Promise.all([storeImages(ctx, input.outcome), storeVideos(ctx, input.outcome)]);
  try {
    const recorded = await ctx.db.begin(async (tx) => {
      const run = await store.getRunRow(tx, before.id, { forUpdate: true });
      const step = run && !TERMINAL.has(run.status) ? await openStepOfAgentRun(tx, run.id, input.agentRunId) : null;
      if (!run || !step) return false;
      const views = input.outcome.ok ? input.outcome.result.views.map((v) => ({ viewport: v.viewport, page: cleanPage(v) })) : input.viewports.map((viewport) => ({ viewport, page: null }));
      for (const { viewport, page } of views) {
        const place = { stepId: step.id, criterionKey: criterion.key, phase: input.phase, viewport };
        if ((await removeEarlierCheck(tx, place, page === null)) === 'kept') continue;
        const screenshots: StoredScreenshot[] = [];
        for (const { shot, sha256, size } of images.filter((i) => i.shot.viewport === viewport)) {
          const file = { sha256, size, name: `${input.phase}-${viewport}-${screenshots.length + 1}.webp`, mimeType: IMAGE_TYPE };
          const fileId = await insertEvidenceFile(tx, { ...file, orgId: run.orgId, runId: run.id, uploadedBy: null, agentRunId: input.agentRunId });
          screenshots.push({ fileId, name: clean(shot.name), address: clean(shot.address), width: shot.width, height: shot.height });
        }
        const video = videos.get(viewport);
        let recording: StoredRecording | null = null;
        if (video) {
          const { sha256, size, film } = video;
          const file = { sha256, size, name: `${input.phase}-${viewport}.webm`, mimeType: VIDEO_TYPE };
          const fileId = await insertEvidenceFile(tx, { ...file, orgId: run.orgId, runId: run.id, uploadedBy: null, agentRunId: input.agentRunId });
          recording = { fileId, width: film.width, height: film.height, durationMs: film.durationMs, cut: film.cut };
        }
        const result = input.outcome.ok ? input.outcome.result : null;
        await insertBrowserCheck(tx, {
          ...place,
          orgId: run.orgId,
          runId: run.id,
          reason: input.outcome.ok ? null : input.outcome.reason,
          detail: input.outcome.ok ? null : clipText(clean(input.outcome.detail), MAX_DETAIL),
          browser: result ? clean(result.browser) : null,
          commitSha: result?.commit ?? null,
          uncommitted: result?.uncommitted ?? null,
          page,
          screenshots,
          recording,
          agentRunId: input.agentRunId,
          authorName: input.agentName,
        });
      }
      if ((await countAgentFiles(tx, run.id)) > AGENT_FILES_PER_RUN_MAX) throw new TooManyFiles();
      return true;
    });
    if (!recorded) return notUsed;
  } catch (err) {
    if (err instanceof TooManyFiles) return { recorded: false, reason: 'too_many', criteria: [] };
    throw err;
  }
  await ctx.bus.emit('workflow.evidence.changed', { runId: before.id }, { audience: { topic: `workflow.run:${before.id}` } });
  return { recorded: true };
}

export interface BrowserCheckContext {
  version: ResultVersionRef | null;
  latestStepIds: ReadonlySet<Id>;
  fileIds: ReadonlySet<Id>;
  fileUrl(fileId: Id): string;
}

function showsOlderVersion(row: BrowserCheckRow, version: ResultVersionRef | null): boolean {
  return version !== null && version.runId !== row.agentRunId && Date.parse(version.createdAt) > Date.parse(row.createdAt);
}

export function wireBrowserCheck(row: BrowserCheckRow, c: BrowserCheckContext): EvidenceBrowserCheck {
  return {
    id: row.id,
    phase: row.phase,
    viewport: row.viewport,
    reason: row.reason,
    detail: row.detail,
    browser: row.browser,
    commitSha: row.commitSha,
    uncommitted: row.uncommitted,
    page: row.page,
    screenshots: row.screenshots.filter((s) => c.fileIds.has(s.fileId)).map((s) => ({ ...s, url: c.fileUrl(s.fileId) })),
    recording: row.recording && c.fileIds.has(row.recording.fileId) ? { ...row.recording, url: c.fileUrl(row.recording.fileId) } : null,
    authorName: row.authorName,
    agentRunId: row.agentRunId,
    outdated: row.phase === 'after' && (!c.latestStepIds.has(row.stepId) || showsOlderVersion(row, c.version)),
    createdAt: row.createdAt,
  };
}
