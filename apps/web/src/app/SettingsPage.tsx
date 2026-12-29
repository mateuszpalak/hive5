import { useState } from 'react';
import { BoxedListSections } from '@/ui';
import { settingsMessages } from './settings.messages';
import { sectionComponent } from './settings/core-sections';
import { SettingsHeaderSlot } from './settings/header-actions';
import { useSettingsPanelInfos, type SettingsPanelInfo, type SettingsSectionInfo } from './settings/panels';
import { SettingsBackLink, SettingsHeading } from './settings/SettingsHeading';
import { SettingsOverview } from './settings/SettingsOverview';
import { SettingsSections } from './settings/SettingsSections';
import { useSettingsLocation } from './settings/use-settings-tab';

function OverviewView({ panels }: { panels: readonly SettingsPanelInfo[] }) {
  const { t } = settingsMessages.useT();
  return (
    <>
      <SettingsHeading title={t('title')} hint={t('overview.hint')} />
      <SettingsOverview panels={panels} />
    </>
  );
}

function PanelView({ panel, section, visit }: { panel: SettingsPanelInfo; section: SettingsSectionInfo | null; visit: string }) {
  const { t } = settingsMessages.useT();
  const [actionSlot, setActionSlot] = useState<HTMLElement | null>(null);
  const [only] = panel.sections;
  const Only = panel.sections.length === 1 && only ? sectionComponent(only) : null;
  return (
    <>
      <SettingsBackLink className="mb-1 md:hidden">{t('back')}</SettingsBackLink>
      <SettingsHeading
        title={panel.label}
        hint={panel.hint}
        scope={panel.scope}
        actions={<div ref={setActionSlot} data-settings-header-actions className="flex shrink-0 flex-wrap items-center gap-2 empty:hidden sm:pt-0.5" />}
      />
      {Only ? (
        <SettingsHeaderSlot value={actionSlot}>
          <Only />
        </SettingsHeaderSlot>
      ) : (
        <SettingsSections panel={panel} target={section?.id ?? null} visit={visit} />
      )}
    </>
  );
}

export function SettingsPage() {
  const panels = useSettingsPanelInfos();
  const { panel, section, subviewId, visit } = useSettingsLocation(panels);
  const Subview = subviewId ? section?.subview?.component : undefined;
  return (
    <div className="h-full overflow-y-auto">
      <div className="w-full max-w-195 px-4 pt-4 pb-10 sm:px-6 sm:pt-6 lg:px-12 lg:pt-7">
        <BoxedListSections>
          {!panel ? (
            <OverviewView panels={panels} />
          ) : Subview && section && subviewId ? (
            <>
              <SettingsBackLink tab={section.id} className="mb-1">
                {panel.label}
              </SettingsBackLink>
              <Subview key={subviewId} id={subviewId} />
            </>
          ) : (
            <PanelView key={panel.id} panel={panel} section={section} visit={visit} />
          )}
        </BoxedListSections>
      </div>
    </div>
  );
}
