import {
  evidenceSummary,
  reviewViewOfStepOutput,
  type EvidenceCriterion,
  type EvidenceEntry,
  type EvidencePack,
  type EvidenceProof,
  type EvidenceRisk,
  type Id,
  type ResultVersionRef,
  type WorkflowGraph,
} from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import { TERMINAL } from '../engine/core.ts';
import { extractJsonBlock } from '../executors/output.ts';
import type { CiStatusCache } from '../gates.ts';
import * as store from '../store.ts';
import type { RunRow, StepRow } from '../types.ts';
import { wireBrowserCheck } from './browser.ts';
import { listBrowserChecks } from './browser-store.ts';
import { namedCommands, readCommandEvidence } from './commands.ts';
import { readEvidenceCi, type EvidenceCi } from './ci.ts';
import { evidenceCriteriaName, graphCriteriaName } from './config.ts';
import { duplicateIds, parseCriteria, type ParsedCriterion } from './criteria.ts';
import { currentVersion } from './record.ts';
import { parseRisks } from './report.ts';
import { criterionVerdict } from './status.ts';
import { approvedDocuments, latestDocument, listEvidence, listEvidenceFiles, type ApprovedDocument, type EvidenceFileRow, type EvidenceRow } from './store.ts';

export const evidenceFileUrl = (runId: Id, fileId: Id): string => `/api/workflows/runs/${runId}/evidence/files/${fileId}`;

interface EntryContext {
  runId: Id;
  version: ResultVersionRef | null;
  latestStepIds: ReadonlySet<Id>;
  files: ReadonlyMap<Id, EvidenceFileRow>;
  names: ReadonlyMap<Id, string>;
  ci: EvidenceCi;
}

function wireProofs(row: EvidenceRow, c: EntryContext): EvidenceProof[] {
  return row.proofs.flatMap((p): EvidenceProof[] => {
    if (p.kind === 'ci') return [c.ci.proof(p.check)];
    if (p.kind !== 'file') return [p];
    const file = c.files.get(p.fileId);
    return file ? [{ kind: 'file', fileId: file.id, name: file.name, mimeType: file.mimeType, size: file.size, url: evidenceFileUrl(c.runId, file.id) }] : [];
  });
}

function wireEntry(row: EvidenceRow, c: EntryContext): EvidenceEntry {
  const onOtherVersion = row.versionId !== (c.version?.id ?? null);
  const fromEarlierAttempt = row.stepId !== null && !c.latestStepIds.has(row.stepId);
  return {
    id: row.id,
    source: row.source,
    status: row.status,
    note: row.note,
    proofs: wireProofs(row, c),
    authorName: (row.createdBy ? c.names.get(row.createdBy) : null) ?? row.authorName,
    agentRunId: row.agentRunId,
    version: row.version,
    outdated: onOtherVersion || fromEarlierAttempt,
    createdAt: row.createdAt,
  };
}

function removedCriteria(approved: readonly ApprovedDocument[], current: readonly ParsedCriterion[]): { id: string; text: string }[] {
  const ids = new Set(current.map((c) => c.id));
  const removed = new Map<string, { id: string; text: string }>();
  for (const doc of approved.slice(1)) for (const c of parseCriteria(doc.body)) if (!ids.has(c.id) && !removed.has(c.id)) removed.set(c.id, { id: c.id, text: c.text });
  return [...removed.values()];
}

function risksOf(graph: WorkflowGraph, steps: readonly StepRow[]): EvidenceRisk[] {
  return graph.nodes.flatMap((node): EvidenceRisk[] => {
    const step = steps.find((s) => s.nodeId === node.id);
    if (node.kind !== 'agent' || step?.status !== 'succeeded' || !step.output) return [];
    const from = node.label || node.id;
    const result = step.output['result'];
    const named = evidenceCriteriaName(node) && typeof result === 'string' ? parseRisks(extractJsonBlock(result)) : [];
    const findings = (reviewViewOfStepOutput(step.output)?.findings ?? []).filter((f) => f.severity === 'blocker' || f.severity === 'major');
    return [...named.map((text) => ({ text, from })), ...findings.map((f) => ({ text: `[${f.severity}] ${f.title}${f.file ? ` (${f.file})` : ''}`, from }))];
  });
}

const usesCi = (criteria: readonly ParsedCriterion[], rows: readonly EvidenceRow[]) => criteria.some((c) => c.ciCheck) || rows.some((r) => r.proofs.some((p) => p.kind === 'ci'));

export async function buildEvidencePack(ctx: ModuleContext, cache: CiStatusCache, run: RunRow, graph: WorkflowGraph, viewerId: Id | null): Promise<EvidencePack | null> {
  const name = graphCriteriaName(graph);
  if (!name) return null;
  const { db } = ctx;
  const [approved, latest, rows, files, steps, version, checks] = await Promise.all([
    approvedDocuments(db, run.id, name),
    latestDocument(db, run.id, name),
    listEvidence(db, run.id),
    listEvidenceFiles(db, run.id),
    store.latestSteps(db, run.id),
    currentVersion(ctx, db, run),
    listBrowserChecks(db, run.id),
  ]);
  const doc = approved[0] ?? null;
  const parsed = parseCriteria((doc ?? latest)?.body ?? '');
  const ci = await readEvidenceCi(ctx, cache, { db, run, steps, version, used: usesCi(parsed, rows) });
  const open = !TERMINAL.has(run.status);
  const commands = await readCommandEvidence(ctx, { run, names: namedCommands(parsed), approved: doc !== null, version, viewerId, open });
  const people = new Set(rows.flatMap((r) => r.createdBy ?? []));
  const names = new Map(people.size ? (await ctx.identity.listMembers(run.orgId)).filter((m) => people.has(m.userId)).map((m) => [m.userId, m.user.name]) : []);
  const context: EntryContext = { runId: run.id, version, latestStepIds: new Set(steps.map((s) => s.id)), files: new Map(files.map((f) => [f.id, f])), names, ci };
  const keys = new Set(parsed.map((c) => c.key));
  const checkContext = { version, latestStepIds: context.latestStepIds, fileIds: new Set(context.files.keys()), fileUrl: (fileId: Id) => evidenceFileUrl(run.id, fileId) };
  const criteria = parsed.map((c): EvidenceCriterion => {
    const entries = rows.filter((r) => r.criterionKey === c.key).map((r) => wireEntry(r, context));
    const browserChecks = checks.filter((b) => b.criterionKey === c.key).map((b) => wireBrowserCheck(b, checkContext));
    const ciCheck = c.ciCheck ? ci.proof(c.ciCheck) : null;
    const commandCheck = (c.deviceCheck && commands?.check(c.deviceCheck)) || null;
    return { key: c.key, id: c.id, text: c.text, ...criterionVerdict(entries, ciCheck, browserChecks, commandCheck), ciCheck, entries, browserChecks, commandCheck };
  });
  return {
    runId: run.id,
    document: {
      name,
      state: doc ? 'approved' : latest ? 'unapproved' : 'missing',
      approvedAt: doc?.approvedAt ?? null,
      changedAfterApproval: doc !== null && latest !== null && latest.body !== doc.body,
    },
    version: version ? { id: version.id, number: version.version, agentRunId: version.runId, commitSha: version.commitSha, createdAt: version.createdAt } : null,
    criteria,
    duplicateIds: duplicateIds(parsed),
    removed: removedCriteria(approved, parsed),
    unmatched: rows.filter((r) => !r.criterionKey || !keys.has(r.criterionKey)).map((r) => ({ ...wireEntry(r, context), criterionId: r.criterionId, criterionText: r.criterionText })),
    risks: risksOf(graph, steps),
    summary: evidenceSummary(criteria),
    ci: ci.summary,
    device: commands?.device ?? null,
    canAdd: open,
  };
}
