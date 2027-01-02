import { clipText, httpUrlSchema, isRecord, type EvidenceReportStatus } from '@hive/contracts';
import { neutralizeDelimiters } from '../../../sdk.ts';
import type { ParsedCriterion } from './criteria.ts';

export type StoredProof =
  | { kind: 'command'; command: string; exitCode: number | null; output: string | null }
  | { kind: 'link'; url: string; label: string | null }
  | { kind: 'ci'; check: string }
  | { kind: 'file'; fileId: string };

export interface ReportedCriterion {
  id: string;
  status: EvidenceReportStatus;
  note: string | null;
  proofs: StoredProof[];
}

const MAX_REPORTED = 300;
const MAX_PROOFS = 10;
const MAX_RISKS = 100;
const SEVERITY: Record<EvidenceReportStatus, number> = { proven: 0, not_checked: 1, failed: 2 };

function text(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return clipText(value.replaceAll('\u0000', '').trim(), max).toWellFormed();
}

function proofOf(raw: unknown): StoredProof | null {
  if (!isRecord(raw)) return null;
  switch (raw['kind']) {
    case 'command': {
      const command = text(raw['command'], 500);
      const exit = raw['exitCode'];
      return command ? { kind: 'command', command, exitCode: Number.isSafeInteger(exit) ? Number(exit) : null, output: text(raw['output'], 4000) || null } : null;
    }
    case 'link': {
      const url = httpUrlSchema.safeParse(raw['url']);
      return url.success ? { kind: 'link', url: url.data, label: text(raw['label'], 200) || null } : null;
    }
    case 'ci': {
      const check = text(raw['check'], 200);
      return check ? { kind: 'ci', check } : null;
    }
    default:
      return null;
  }
}

function statusOf(raw: unknown): EvidenceReportStatus {
  return raw === 'proven' || raw === 'failed' ? raw : 'not_checked';
}

export function parseReport(fields: Record<string, unknown> | null): ReportedCriterion[] {
  const raw = fields?.['criteria'];
  if (!Array.isArray(raw)) return [];
  const out = new Map<string, ReportedCriterion>();
  for (const item of raw.slice(0, MAX_REPORTED)) {
    if (!isRecord(item)) continue;
    const id = text(item['id'], 80).toUpperCase();
    if (!id) continue;
    const proofs = (Array.isArray(item['proofs']) ? item['proofs'] : []).slice(0, MAX_PROOFS).flatMap((p) => proofOf(p) ?? []);
    const next: ReportedCriterion = { id, status: statusOf(item['status']), note: text(item['note'], 1000) || null, proofs };
    const earlier = out.get(id);
    if (!earlier) {
      out.set(id, next);
      continue;
    }
    earlier.status = SEVERITY[next.status] > SEVERITY[earlier.status] ? next.status : earlier.status;
    earlier.note = [earlier.note, next.note].filter(Boolean).join('\n') || null;
    earlier.proofs = [...earlier.proofs, ...next.proofs].slice(0, MAX_PROOFS);
  }
  return [...out.values()];
}

export function parseRisks(fields: Record<string, unknown> | null): string[] {
  const raw = fields?.['risks'];
  return (Array.isArray(raw) ? raw : []).slice(0, MAX_RISKS).flatMap((r) => text(r, 1000) || []);
}

const REPORT_EXAMPLE = JSON.stringify({
  criteria: [
    { id: 'AC-1', status: 'proven', note: 'What you did and saw', proofs: [{ kind: 'command', command: 'npm test -- export', exitCode: 0, output: 'the last lines' }] },
    { id: 'AC-2', status: 'failed', note: 'What went wrong', proofs: [{ kind: 'link', url: 'https://example.com/log', label: 'Log' }] },
    { id: 'AC-3', status: 'not_checked', note: 'Why it was not checked', proofs: [] },
  ],
  risks: ['What stays untested and why'],
});

export function evidenceInstructions(name: string, criteria: readonly ParsedCriterion[]): string {
  const list = criteria
    .map(
      (c) => `- ${c.id}: ${neutralizeDelimiters(c.text).replace(/\n/g, '\n  ')}${c.ciCheck ? ` (CI check: ${c.ciCheck})` : ''}${c.deviceCheck ? ` (command run by the device: ${c.deviceCheck})` : ''}`,
    )
    .join('\n');
  return [
    `Evidence for every acceptance criterion of "${name}":`,
    list || '(the document has no criteria written as "- **AC-1**: ...")',
    'In the JSON block at the end of your answer add, next to the other fields, "criteria" with one entry for every criterion above and "risks" with what stays untested. Example:',
    `\`\`\`json\n${REPORT_EXAMPLE}\n\`\`\``,
    'status is "proven", "failed" or "not_checked". A proof is a command you ran, an http(s) link or a CI check ({"kind":"ci","check":"name"}). When you have the tool browser_check and the criterion shows in the user interface, call it with the criterion id: its screenshots count as proof and appear next to the criterion. "proven" without a proof does not count. Hive5 shows your entries to people as your claim, not as a verified result, so write "not_checked" when you did not check something. A command marked "run by the device" is run by Hive5 after your work, when a person starts it: you can run it too, but your result of it stays a claim.',
  ].join('\n\n');
}
