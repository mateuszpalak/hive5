import { RUN_TRIGGER_LABELS, type RunProvenance } from '@hive/contracts';

/**
 * Why an automation run started and whether it acted with the owner's authority
 * (PLAN §15.1 p.3b). Runs recorded before v3 have no provenance.
 */
export function runProvenanceText(p: RunProvenance | null | undefined, names: { actor?: string | undefined; ownerId?: string } = {}): { label: string; authority: string; trusted: boolean } | null {
  if (!p) return null;
  const who = p.kind === 'user' ? (names.actor ?? null) : null;
  const source = p.kind === 'webhook' || p.kind === 'event' ? p.sourceId : null;
  const label = [RUN_TRIGGER_LABELS[p.kind], who, source].filter(Boolean).join(' · ');
  return {
    label,
    trusted: p.onBehalfOfOwner,
    authority: p.onBehalfOfOwner
      ? 'Działała z uprawnieniami właściciela automatyzacji'
      : p.kind === 'user'
        ? 'Uruchomiła ją inna osoba niż właściciel — bez uprawnień właściciela; agenci działali na serwerze z najmniejszymi uprawnieniami'
        : 'Wyzwolona z zewnątrz — bez uprawnień właściciela; agenci działali na serwerze z najmniejszymi uprawnieniami',
  };
}
