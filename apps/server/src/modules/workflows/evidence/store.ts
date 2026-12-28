import type { EvidenceReportStatus, Id, IsoDate } from '@hive/contracts';
import type { Queryable } from '../../../sdk.ts';
import type { StoredProof } from './report.ts';

export interface EvidenceRow {
  id: Id;
  orgId: Id;
  runId: Id;
  stepId: Id | null;
  criterionId: string;
  criterionKey: string | null;
  criterionText: string | null;
  source: 'agent' | 'person';
  status: EvidenceReportStatus;
  note: string | null;
  proofs: StoredProof[];
  versionId: Id | null;
  version: number | null;
  agentRunId: Id | null;
  authorName: string | null;
  createdBy: Id | null;
  createdAt: IsoDate;
}

export interface EvidenceFileRow {
  id: Id;
  sha256: string;
  name: string;
  mimeType: string;
  size: number;
}

export type NewEvidence = Omit<EvidenceRow, 'id' | 'createdAt'>;

export async function insertEvidence(db: Queryable, e: NewEvidence): Promise<void> {
  await db`
    INSERT INTO workflow_evidence (org_id, run_id, step_id, criterion_id, criterion_key, criterion_text, source, status, note, proofs, version_id, version, agent_run_id, author_name, created_by)
    VALUES (${e.orgId}, ${e.runId}, ${e.stepId}, ${e.criterionId}, ${e.criterionKey}, ${e.criterionText}, ${e.source}, ${e.status}, ${e.note}, ${db.json(e.proofs)}, ${e.versionId}, ${e.version},
            ${e.agentRunId}, ${e.authorName}, ${e.createdBy})`;
}

export async function listEvidence(db: Queryable, runId: Id): Promise<EvidenceRow[]> {
  return db<EvidenceRow[]>`SELECT * FROM workflow_evidence WHERE run_id = ${runId} ORDER BY created_at, id`;
}

export async function copyStepEvidence(db: Queryable, fromStepId: Id, runId: Id, stepId: Id): Promise<void> {
  await db`
    INSERT INTO workflow_evidence (org_id, run_id, step_id, criterion_id, criterion_key, criterion_text, source, status, note, proofs, version_id, version, agent_run_id, author_name, created_by, created_at)
    SELECT org_id, ${runId}, ${stepId}, criterion_id, criterion_key, criterion_text, source, status, note, proofs, version_id, version, agent_run_id, author_name, created_by, created_at
    FROM workflow_evidence WHERE step_id = ${fromStepId}`;
}

export async function insertEvidenceFile(db: Queryable, f: Omit<EvidenceFileRow, 'id'> & { orgId: Id; runId: Id; uploadedBy: Id | null; agentRunId?: Id }): Promise<Id> {
  const [row] = await db<{ id: Id }[]>`
    INSERT INTO workflow_evidence_files (org_id, run_id, sha256, name, mime_type, size, uploaded_by, agent_run_id)
    VALUES (${f.orgId}, ${f.runId}, ${f.sha256}, ${f.name}, ${f.mimeType}, ${f.size}, ${f.uploadedBy}, ${f.agentRunId ?? null}) RETURNING id`;
  return row!.id;
}

export async function listEvidenceFiles(db: Queryable, runId: Id): Promise<EvidenceFileRow[]> {
  return db<EvidenceFileRow[]>`SELECT id, sha256, name, mime_type, size::float8 AS size FROM workflow_evidence_files WHERE run_id = ${runId}`;
}

export async function getEvidenceFile(db: Queryable, runId: Id, fileId: Id): Promise<EvidenceFileRow | null> {
  const [row] = await db<EvidenceFileRow[]>`
    SELECT id, sha256, name, mime_type, size::float8 AS size FROM workflow_evidence_files WHERE id = ${fileId} AND run_id = ${runId}`;
  return row ?? null;
}

export async function countEvidenceFiles(db: Queryable, runId: Id): Promise<number> {
  const [row] = await db<{ n: number }[]>`SELECT count(*)::int AS n FROM workflow_evidence_files WHERE run_id = ${runId}`;
  return row?.n ?? 0;
}

export async function referencedBlobs(db: Queryable): Promise<Set<string>> {
  const rows = await db<{ sha256: string }[]>`SELECT DISTINCT sha256 FROM workflow_evidence_files`;
  return new Set(rows.map((r) => r.sha256));
}

export interface ApprovedDocument {
  body: string;
  artifactId: Id;
  approvedAt: IsoDate;
}

export async function approvedDocuments(db: Queryable, runId: Id, name: string): Promise<ApprovedDocument[]> {
  return db<ApprovedDocument[]>`
    SELECT coalesce(d.body, '') AS body, d.id AS artifact_id, a.decided_at AS approved_at
    FROM workflow_approvals a
    CROSS JOIN LATERAL (
      SELECT id, body FROM workflow_artifacts
      WHERE run_id = a.run_id AND name = ${name} AND created_at <= a.decided_at
      ORDER BY created_at DESC, id DESC LIMIT 1
    ) d
    WHERE a.run_id = ${runId} AND a.status = 'approved' AND a.decided_at IS NOT NULL AND a.required_artifacts @> ${db.json([name])}
    ORDER BY a.decided_at DESC`;
}

export async function latestDocument(db: Queryable, runId: Id, name: string): Promise<{ id: Id; body: string } | null> {
  const [row] = await db<{ id: Id; body: string }[]>`
    SELECT id, coalesce(body, '') AS body FROM workflow_artifacts WHERE run_id = ${runId} AND name = ${name} ORDER BY created_at DESC, id DESC LIMIT 1`;
  return row ?? null;
}

export async function flowRunIds(db: Queryable, runId: Id): Promise<Id[]> {
  const rows = await db<{ id: Id }[]>`
    SELECT r.id FROM workflow_runs r, workflow_runs me
    WHERE me.id = ${runId} AND (r.id = coalesce(me.flow_id, me.id) OR r.flow_id = coalesce(me.flow_id, me.id))`;
  return rows.map((r) => r.id);
}
