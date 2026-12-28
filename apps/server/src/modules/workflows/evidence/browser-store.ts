import type { BrowserPageFindings, BrowserPhase, BrowserReason, BrowserViewport, EvidenceScreenshot, Id, IsoDate } from '@hive/contracts';
import type { Queryable } from '../../../sdk.ts';
import type { StepRow } from '../types.ts';
import { insertEvidenceFile, listEvidenceFiles } from './store.ts';

export type StoredScreenshot = Omit<EvidenceScreenshot, 'url'>;

export interface BrowserCheckRow {
  id: Id;
  orgId: Id;
  runId: Id;
  stepId: Id;
  criterionKey: string;
  phase: BrowserPhase;
  viewport: BrowserViewport;
  reason: BrowserReason | null;
  detail: string | null;
  browser: string | null;
  commitSha: string | null;
  uncommitted: boolean | null;
  page: BrowserPageFindings | null;
  screenshots: StoredScreenshot[];
  agentRunId: Id;
  authorName: string;
  createdAt: IsoDate;
}

export type NewBrowserCheck = Omit<BrowserCheckRow, 'id' | 'createdAt'> & { createdAt?: IsoDate };

export async function openStepOfAgentRun(db: Queryable, runId: Id, agentRunId: Id): Promise<StepRow | null> {
  const [row] = await db<StepRow[]>`
    SELECT * FROM workflow_steps WHERE run_id = ${runId} AND node_kind = 'agent' AND finished_at IS NULL AND meta->>'agentRunId' = ${agentRunId}
    ORDER BY attempt DESC LIMIT 1`;
  return row ?? null;
}

export async function listBrowserChecks(db: Queryable, runId: Id): Promise<BrowserCheckRow[]> {
  return db<BrowserCheckRow[]>`SELECT * FROM workflow_browser_checks WHERE run_id = ${runId} ORDER BY created_at, id`;
}

export async function countAgentFiles(db: Queryable, runId: Id): Promise<number> {
  const [row] = await db<{ n: number }[]>`SELECT count(*)::int AS n FROM workflow_evidence_files WHERE run_id = ${runId} AND agent_run_id IS NOT NULL`;
  return row?.n ?? 0;
}

export async function insertBrowserCheck(db: Queryable, c: NewBrowserCheck): Promise<void> {
  await db`
    INSERT INTO workflow_browser_checks (org_id, run_id, step_id, criterion_key, phase, viewport, reason, detail, browser, commit_sha, uncommitted, page, screenshots, agent_run_id, author_name, created_at)
    VALUES (${c.orgId}, ${c.runId}, ${c.stepId}, ${c.criterionKey}, ${c.phase}, ${c.viewport}, ${c.reason}, ${c.detail}, ${c.browser}, ${c.commitSha}, ${c.uncommitted},
            ${c.page ? db.json({ ...c.page }) : null}, ${db.json(c.screenshots.map((s) => ({ ...s })))}, ${c.agentRunId}, ${c.authorName}, coalesce(${c.createdAt ?? null}::timestamptz, clock_timestamp()))`;
}

export async function removeEarlierCheck(db: Queryable, c: Pick<NewBrowserCheck, 'stepId' | 'criterionKey' | 'phase' | 'viewport'>, keepIfDone: boolean): Promise<'removed' | 'kept'> {
  const [earlier] = await db<Pick<BrowserCheckRow, 'id' | 'reason' | 'screenshots'>[]>`
    SELECT id, reason, screenshots FROM workflow_browser_checks
    WHERE step_id = ${c.stepId} AND criterion_key = ${c.criterionKey} AND phase = ${c.phase} AND viewport = ${c.viewport}`;
  if (!earlier) return 'removed';
  if (keepIfDone && earlier.reason === null) return 'kept';
  await db`DELETE FROM workflow_browser_checks WHERE id = ${earlier.id}`;
  await db`DELETE FROM workflow_evidence_files WHERE id = ANY(${earlier.screenshots.map((s) => s.fileId)}) AND agent_run_id IS NOT NULL`;
  return 'removed';
}

export async function copyStepBrowserChecks(db: Queryable, from: { runId: Id; stepId: Id }, to: { runId: Id; stepId: Id }): Promise<void> {
  const checks = (await listBrowserChecks(db, from.runId)).filter((c) => c.stepId === from.stepId);
  if (!checks.length) return;
  const files = new Map((await listEvidenceFiles(db, from.runId)).map((f) => [f.id, f]));
  for (const check of checks) {
    const screenshots: StoredScreenshot[] = [];
    for (const shot of check.screenshots) {
      const file = files.get(shot.fileId);
      if (file) screenshots.push({ ...shot, fileId: await insertEvidenceFile(db, { ...file, orgId: check.orgId, runId: to.runId, uploadedBy: null, agentRunId: check.agentRunId }) });
    }
    await insertBrowserCheck(db, { ...check, runId: to.runId, stepId: to.stepId, screenshots });
  }
}
