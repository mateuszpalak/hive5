import { useQueries } from '@tanstack/react-query';
import { useSession } from '@/shell';
import { useIntegrations } from './api';
import { integrationState } from './integration-logic';
import { prFixSwitchQuery } from './pr-fix/api';
import { prFixMessages } from './pr-fix/pr-fix.messages';
import { settingsPanelMessages } from './settings-panel.messages';

const MAX_PROJECTS_TO_ASK = 10;

export function useIntegrationsValue(): string | null {
  const { data, isError } = useIntegrations();
  if (isError || !data) return null;
  if (data.length === 0) return settingsPanelMessages.t('value.noneInstalled');
  return data.map((i) => `${i.name}: ${settingsPanelMessages.t(`value.${integrationState(i)}`)}`).join(' · ');
}

export function usePrFixValue(): string | null {
  const { user, org, projects } = useSession();
  const asked = projects.length <= MAX_PROJECTS_TO_ASK ? projects : [];
  const answers = useQueries({ queries: asked.map((p) => prFixSwitchQuery(org.id, p.id)) });
  if (asked.length === 0 || answers.some((a) => a.isError || !a.data)) return null;
  const on = asked.filter((_, i) => answers[i]?.data?.people.some((p) => p.userId === user.id));
  return on.length ? prFixMessages.t('value.on', { list: on.map((p) => p.name).join(', ') }) : prFixMessages.t('value.off');
}
