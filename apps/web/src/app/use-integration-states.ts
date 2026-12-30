import { automationIntegrationsResponseSchema, type AutomationIntegrationSummary } from '@hive/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useModulesOff } from '@/lib/org-modules';
import { useSession } from './session';

export type IntegrationSlug = 'github' | 'linear' | 'sentry';
export type IntegrationState = 'connected' | 'not_connected' | 'unknown';

export const INTEGRATIONS_TAB = 'automations-integrations';

const isConnected = (app: AutomationIntegrationSummary) => app.available && app.configured && app.enabled;

export const integrationStatesKey = (orgId: string) => ['core', 'integration-states', orgId] as const;

function useIntegrations(enabled: boolean) {
  const { org } = useSession();
  const off = useModulesOff();
  const readable = !off.has('automations');
  const { data } = useQuery({
    queryKey: integrationStatesKey(org.id),
    queryFn: async () => (await api.get('/api/automations/integrations', automationIntegrationsResponseSchema)).integrations,
    enabled: enabled && readable,
  });
  return { data: readable ? data : undefined, off };
}

export interface IntegrationApp {
  slug: string;
  name: string;
  icon: string | null;
  connected: boolean;
}

export function useIntegrationApps(): IntegrationApp[] {
  const { data, off } = useIntegrations(true);
  return (data ?? [])
    .filter((app) => !off.has(`integrations-${app.slug}`))
    .map((app) => ({ slug: app.slug, name: app.name, icon: app.icon, connected: isConnected(app) }))
    .sort((a, b) => Number(b.connected) - Number(a.connected));
}

export function useIntegrationStates(enabled = true): (slug: IntegrationSlug) => IntegrationState {
  const { data, off } = useIntegrations(enabled);
  return (slug) => {
    if (off.has(`integrations-${slug}`)) return 'not_connected';
    if (!data) return 'unknown';
    const app = data.find((i) => i.slug === slug);
    return app && isConnected(app) ? 'connected' : 'not_connected';
  };
}
