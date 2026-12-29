import { useGateRules } from './api';
import { settingsPanelMessages } from './settings-panel.messages';

const { t } = settingsPanelMessages;

export function useGateRulesValue(): string | null {
  const { data, isError } = useGateRules();
  if (isError || !data) return null;
  const org = data.org ? t('value.org') : t('value.orgNone');
  return data.projects.length ? `${org} · ${t('value.projects', { count: data.projects.length })}` : org;
}
