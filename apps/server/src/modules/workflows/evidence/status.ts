import type { CriterionStatus, EvidenceEntry, EvidenceProof, EvidenceSource } from '@hive/contracts';

type CiProof = Extract<EvidenceProof, { kind: 'ci' }>;

export interface CriterionVerdict {
  status: CriterionStatus;
  source: EvidenceSource | null;
  outdated: boolean;
}

function ciVerdict(ci: CiProof | null): 'proven' | 'failed' | null {
  if (!ci?.sameVersion) return null;
  if (ci.state === 'success') return 'proven';
  return ci.state === 'failure' ? 'failed' : null;
}

export function criterionVerdict(entries: readonly EvidenceEntry[], ci: CiProof | null): CriterionVerdict {
  const current = entries.filter((e) => !e.outdated).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const person = current.findLast((e) => e.source === 'person');
  const agent = current.findLast((e) => e.source === 'agent');
  const fromCi = ciVerdict(ci);
  if (fromCi === 'failed') return { status: 'failed', source: 'ci', outdated: false };
  if (agent?.status === 'failed' && !(person && person.createdAt > agent.createdAt)) return { status: 'failed', source: 'agent', outdated: false };
  if (person) return { status: person.status, source: 'person', outdated: false };
  if (fromCi === 'proven') return { status: 'proven', source: 'ci', outdated: false };
  if (agent?.status === 'proven' && agent.proofs.length > 0) return { status: 'claimed', source: 'agent', outdated: false };
  return { status: 'not_checked', source: agent ? 'agent' : null, outdated: current.length === 0 && entries.length > 0 };
}
