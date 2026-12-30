import { useSemantic } from './api';
import { settingsPanelMessages } from './settings-panel.messages';

const { t } = settingsPanelMessages;

export function useKnowledgeSearchValue(): string | null {
  const { data, isError } = useSemantic();
  if (isError || !data) return null;
  const { available, enabled, phase } = data.status;
  if (!available) return t('value.unavailable');
  if (!enabled) return t('value.off');
  return phase === 'error' ? t('value.error') : t('value.on');
}
