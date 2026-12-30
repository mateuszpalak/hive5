import { useTeamSettings } from './api';
import { teamMessages } from './messages';

const { t } = teamMessages;

const SHARED_WITH = { nobody: 'value.nobody', selected: 'value.selected', org: 'value.org' } as const;

export function useTeamLimitsValue(): string | null {
  const { data, isError } = useTeamSettings();
  if (isError || !data) return null;
  return `${t(SHARED_WITH[data.visibility])} · ${data.acceptsRequests ? t('value.accepts') : t('value.acceptsNot')}`;
}
