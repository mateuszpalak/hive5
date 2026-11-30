import { RUN_TRIGGER_KINDS, type RunProvenance } from '@hive/contracts';
import { lazyRecord } from '@/shell';
import { automationsMessages } from './messages';

const { t } = automationsMessages;
/** web translation of `RUN_TRIGGER_LABELS` (PLQ-478) */
const TRIGGER_LABEL = lazyRecord(RUN_TRIGGER_KINDS, (k) => t(`trigger.${k}`));

/**
 * Why an automation run started and whether it acted with the owner's authority
 * (PLAN §15.1 p.3b). Runs recorded before v3 have no provenance.
 */
export function runProvenanceText(p: RunProvenance | null | undefined, names: { actor?: string | undefined; ownerId?: string } = {}): { label: string; authority: string; trusted: boolean } | null {
  if (!p) return null;
  const who = p.kind === 'user' ? (names.actor ?? null) : null;
  const source = p.kind === 'webhook' || p.kind === 'event' ? p.sourceId : null;
  const label = [TRIGGER_LABEL[p.kind], who, source].filter(Boolean).join(' · ');
  return {
    label,
    trusted: p.onBehalfOfOwner,
    authority: p.onBehalfOfOwner ? t('authority.owner') : p.kind === 'user' ? t('authority.otherUser') : t('authority.external'),
  };
}
