import { RUN_TRIGGER_KINDS, type RunProvenance } from '@hive/contracts';
import { lazyRecord } from '@/shell';
import { automationsMessages } from './messages';

const { t } = automationsMessages;
const TRIGGER_LABEL = lazyRecord(RUN_TRIGGER_KINDS, (k) => t(`trigger.${k}`));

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
