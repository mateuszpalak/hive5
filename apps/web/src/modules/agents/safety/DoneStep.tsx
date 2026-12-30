import { Gauge, Globe, ShieldCheck } from 'lucide-react';
import { ListGroup, ListRow } from '@/ui';
import { safetyMessages } from './messages';
import type { SafetyPart, SafetyRow } from './model';
import { changesText } from './values';

const PANELS = [
  { tab: 'agents-autonomy', icon: Gauge, parts: ['autonomy', 'brake'] },
  { tab: 'agents-network', icon: Globe, parts: ['network'] },
  { tab: 'workflows-gate-rules', icon: ShieldCheck, parts: ['gates'] },
] as const satisfies readonly { tab: string; icon: typeof Gauge; parts: readonly SafetyPart[] }[];

export function DoneStep({ saved, parts, onOpen }: { saved: Partial<Record<SafetyPart, SafetyRow[]>>; parts: readonly SafetyPart[]; onOpen: (tab: string) => void }) {
  const { t } = safetyMessages.useT();
  return (
    <section className="space-y-2" aria-label={t('done.panels')}>
      <h4 className="text-sm font-semibold">{t('done.panels')}</h4>
      <ListGroup>
        {PANELS.filter((panel) => panel.parts.some((part) => parts.includes(part))).map(({ tab, icon: Icon, parts: shown }) => {
          const changes = shown.flatMap((part) => (saved[part] ?? []).filter((row) => row.changed));
          return (
            <ListRow
              key={tab}
              leading={<Icon className="text-muted" aria-hidden />}
              title={t(`done.${tab}`)}
              description={changes.length ? changesText(changes) : t('unchanged')}
              onClick={() => onOpen(tab)}
            />
          );
        })}
      </ListGroup>
      <p className="pt-2 text-small text-pretty text-muted">{t('done.later')}</p>
    </section>
  );
}
