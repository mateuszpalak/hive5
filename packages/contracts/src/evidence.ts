import { z } from 'zod';
import { httpUrlSchema } from './external-url.ts';
import { evidenceBrowserCheckSchema, type EvidenceBrowserCheck } from './browser-check.ts';
import { evidenceCommandCheckSchema, evidenceDeviceSchema, type EvidenceCommandCheck, type EvidenceDevice } from './command-check.ts';
import type { CiCheckState } from './gates.ts';
import type { Id, IsoDate } from './primitives.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from './wire-schema.ts';

export const EVIDENCE_FILE_MAX_BYTES = 25 * 1024 * 1024;
export const EVIDENCE_FILES_PER_RUN_MAX = 100;
export const EVIDENCE_NOTE_MAX = 2000;
export const EVIDENCE_FILE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'video/mp4', 'video/webm', 'application/pdf', 'text/plain'] as const;

export const EVIDENCE_SOURCES = ['agent', 'device', 'ci', 'person'] as const;
export type EvidenceSource = (typeof EVIDENCE_SOURCES)[number];

export const EVIDENCE_REPORT_STATUSES = ['proven', 'failed', 'not_checked'] as const;
export type EvidenceReportStatus = (typeof EVIDENCE_REPORT_STATUSES)[number];

export const CRITERION_STATUSES = ['proven', 'passed', 'claimed', 'failed', 'not_checked'] as const;
export type CriterionStatus = (typeof CRITERION_STATUSES)[number];

export type EvidenceProof =
  | { kind: 'command'; command: string; exitCode: number | null; output: string | null }
  | { kind: 'link'; url: string; label: string | null }
  | { kind: 'ci'; check: string; state: CiCheckState | 'unknown'; url: string | null; sameVersion: boolean }
  | { kind: 'file'; fileId: Id; name: string; mimeType: string; size: number; url: string };

export interface EvidenceEntry {
  id: Id;
  source: EvidenceSource;
  status: EvidenceReportStatus;
  note: string | null;
  proofs: EvidenceProof[];
  authorName: string | null;
  agentRunId: Id | null;
  version: number | null;
  outdated: boolean;
  createdAt: IsoDate;
}

export interface EvidenceCriterion {
  key: string;
  id: string;
  text: string;
  status: CriterionStatus;
  source: EvidenceSource | null;
  outdated: boolean;
  ciCheck: Extract<EvidenceProof, { kind: 'ci' }> | null;
  entries: EvidenceEntry[];
  browserChecks: EvidenceBrowserCheck[];
  commandCheck: EvidenceCommandCheck | null;
}

export interface EvidenceSummary {
  total: number;
  proven: number;
  passed: number;
  claimed: number;
  failed: number;
  notChecked: number;
}

export interface EvidenceVersion {
  id: Id;
  number: number;
  agentRunId: Id;
  commitSha: string;
  createdAt: IsoDate;
}

export interface EvidenceRisk {
  text: string;
  from: string;
}

export interface EvidencePack {
  runId: Id;
  document: { name: string; state: 'approved' | 'unapproved' | 'missing'; approvedAt: IsoDate | null; changedAfterApproval: boolean };
  version: EvidenceVersion | null;
  criteria: EvidenceCriterion[];
  duplicateIds: string[];
  removed: { id: string; text: string }[];
  unmatched: (EvidenceEntry & { criterionId: string; criterionText: string | null })[];
  risks: EvidenceRisk[];
  summary: EvidenceSummary;
  ci: { state: 'not_used' | 'no_target' | 'not_connected' | 'error' | 'read'; error: string | null };
  device: EvidenceDevice | null;
  canAdd: boolean;
}

const ciStateSchema = tolerantEnum(['success', 'failure', 'pending', 'unknown'], 'unknown');
const ciProofSchema = z.object({ kind: z.literal('ci'), check: z.string(), state: ciStateSchema, url: httpUrlSchema.nullable(), sameVersion: z.boolean() });
const proofSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('command'), command: z.string(), exitCode: z.number().int().nullable(), output: z.string().nullable() }),
  z.object({ kind: z.literal('link'), url: httpUrlSchema, label: z.string().nullable() }),
  ciProofSchema,
  z.object({ kind: z.literal('file'), fileId: idSchema, name: z.string(), mimeType: z.string(), size: z.number(), url: z.string().startsWith('/api/') }),
]);

const entryFields = {
  id: idSchema,
  source: tolerantEnum(EVIDENCE_SOURCES, 'agent'),
  status: tolerantEnum(EVIDENCE_REPORT_STATUSES, 'not_checked'),
  note: z.string().nullable(),
  proofs: z.array(proofSchema),
  authorName: z.string().nullable(),
  agentRunId: idSchema.nullable(),
  version: z.number().int().nullable(),
  outdated: z.boolean(),
  createdAt: isoDateSchema,
};

export const evidencePackSchema = conforms<EvidencePack>()(
  z.object({
    runId: idSchema,
    document: z.object({
      name: z.string(),
      state: tolerantEnum(['approved', 'unapproved', 'missing'], 'unapproved'),
      approvedAt: isoDateSchema.nullable(),
      changedAfterApproval: z.boolean(),
    }),
    version: z.object({ id: idSchema, number: z.number().int(), agentRunId: idSchema, commitSha: z.string(), createdAt: isoDateSchema }).nullable(),
    criteria: z.array(
      z.object({
        key: z.string(),
        id: z.string(),
        text: z.string(),
        status: tolerantEnum(CRITERION_STATUSES, 'not_checked'),
        source: tolerantEnum(EVIDENCE_SOURCES, 'agent').nullable(),
        outdated: z.boolean(),
        ciCheck: ciProofSchema.nullable(),
        entries: z.array(z.object(entryFields)),
        browserChecks: z.array(evidenceBrowserCheckSchema).default([]),
        commandCheck: evidenceCommandCheckSchema.nullable().default(null),
      }),
    ),
    duplicateIds: z.array(z.string()),
    removed: z.array(z.object({ id: z.string(), text: z.string() })),
    unmatched: z.array(z.object({ ...entryFields, criterionId: z.string(), criterionText: z.string().nullable() })),
    risks: z.array(z.object({ text: z.string(), from: z.string() })),
    summary: z.object({ total: z.number(), proven: z.number(), passed: z.number().default(0), claimed: z.number(), failed: z.number(), notChecked: z.number() }),
    ci: z.object({ state: tolerantEnum(['not_used', 'no_target', 'not_connected', 'error', 'read'], 'error'), error: z.string().nullable() }),
    device: evidenceDeviceSchema.nullable().default(null),
    canAdd: z.boolean(),
  }),
);

export const evidencePackResponseSchema = z.object({ pack: evidencePackSchema.nullable() });

export const addEvidenceFieldsSchema = z.object({
  criterionKey: z.string().min(1).max(200),
  versionId: z.string().uuid().nullable(),
  status: z.enum(['proven', 'failed']),
  note: z.string().trim().max(EVIDENCE_NOTE_MAX).default(''),
  url: httpUrlSchema.optional(),
});
export type AddEvidenceFields = z.infer<typeof addEvidenceFieldsSchema>;

export function evidenceSummary(criteria: readonly Pick<EvidenceCriterion, 'status'>[]): EvidenceSummary {
  const count = (status: CriterionStatus) => criteria.filter((c) => c.status === status).length;
  return { total: criteria.length, proven: count('proven'), passed: count('passed'), claimed: count('claimed'), failed: count('failed'), notChecked: count('not_checked') };
}
