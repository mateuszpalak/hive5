import { commandPassed, type CriterionStatus, type EvidenceBrowserCheck, type EvidenceCommandCheck, type EvidenceEntry, type EvidenceProof, type EvidenceSource } from '@hive/contracts';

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

function shown(check: EvidenceBrowserCheck): boolean {
  return check.reason === null && check.page?.stepError === null && check.screenshots.length > 0;
}

export function criterionVerdict(
  entries: readonly EvidenceEntry[],
  ci: CiProof | null,
  browserChecks: readonly EvidenceBrowserCheck[] = [],
  command: EvidenceCommandCheck | null = null,
): CriterionVerdict {
  const current = entries.filter((e) => !e.outdated).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const person = current.findLast((e) => e.source === 'person');
  const agent = current.findLast((e) => e.source === 'agent');
  const fromCi = ciVerdict(ci);
  if (fromCi === 'failed') return { status: 'failed', source: 'ci', outdated: false };
  if (agent?.status === 'failed' && !(person && person.createdAt > agent.createdAt)) return { status: 'failed', source: 'agent', outdated: false };
  const onDevice = commandPassed(command);
  if (onDevice === false && !(person && command?.finishedAt && person.createdAt > command.finishedAt)) return { status: 'failed', source: 'device', outdated: false };
  if (person) return { status: person.status, source: 'person', outdated: false };
  if (fromCi === 'proven') return { status: 'proven', source: 'ci', outdated: false };
  if (onDevice) return { status: 'passed', source: 'device', outdated: false };
  const afterChange = browserChecks.filter((c) => c.phase === 'after' && !c.outdated);
  const browserWasImpossible = afterChange.length > 0 && afterChange.every((c) => c.reason !== null);
  if (agent?.status === 'proven' && !browserWasImpossible && (agent.proofs.length > 0 || afterChange.some(shown))) return { status: 'claimed', source: 'agent', outdated: false };
  return { status: 'not_checked', source: agent || afterChange.length > 0 ? 'agent' : null, outdated: current.length === 0 && entries.length > 0 };
}
