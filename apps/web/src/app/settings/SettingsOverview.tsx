import { ChevronRight, RotateCcw } from 'lucide-react';
import { errorMessage, reopenOnboardingFlowPatch } from '@hive/contracts';
import { ListGroup, ListRow, ListSection, toast } from '@/ui';
import { useSession } from '../session';
import { settingsMessages } from '../settings.messages';
import { sectionValueHook } from './core-sections';
import { GROUP_LABEL, GROUP_ORDER, type SettingsPanelInfo } from './panels';
import { SectionValue } from './SectionValue';

const Chevron = () => <ChevronRight className="size-4 text-subtle" aria-hidden />;

function PanelValues({ panel }: { panel: SettingsPanelInfo }) {
  const known = panel.sections.filter((s) => sectionValueHook(s));
  if (known.length === 0) return <>{panel.hint}</>;
  return (
    <span className="flex min-h-4 flex-col sm:flex-row sm:gap-x-3" data-settings-values={panel.id}>
      {known.map((s) => (
        <span key={s.id} className="block min-h-4 min-w-0 truncate first-letter:uppercase sm:shrink-0 sm:last:shrink sm:empty:hidden">
          <SectionValue section={s} name={panel.sections.length > 1 && s.label !== panel.label ? s.label : null} />
        </span>
      ))}
    </span>
  );
}

export function SettingsOverview({ panels }: { panels: readonly SettingsPanelInfo[] }) {
  const { updateSettings } = useSession();
  const { t } = settingsMessages.useT();
  return (
    <div className="space-y-5">
      {GROUP_ORDER.map((group) => {
        const list = panels.filter((p) => p.group === group);
        return (
          list.length > 0 && (
            <ListSection key={group} title={GROUP_LABEL[group]}>
              <ListGroup aria-label={GROUP_LABEL[group]}>
                {list.map((p) => (
                  <ListRow
                    key={p.id}
                    to="/settings"
                    search={{ tab: p.id }}
                    leading={<p.icon className="text-muted" aria-hidden />}
                    title={p.label}
                    description={<PanelValues panel={p} />}
                    meta={<Chevron />}
                  />
                ))}
              </ListGroup>
            </ListSection>
          )
        );
      })}
      <ListSection title={t('setup.title')}>
        <ListGroup>
          <ListRow
            onClick={() => void updateSettings(reopenOnboardingFlowPatch()).catch((err: unknown) => toast.error(errorMessage(err)))}
            leading={<RotateCcw className="text-muted" aria-hidden />}
            title={t('setup.rerun')}
            description={t('setup.rerunHint')}
            meta={<Chevron />}
          />
        </ListGroup>
      </ListSection>
    </div>
  );
}
