import { automationIntegrationsResponseSchema, type AutomationIntegrationSummary, type CatalogItemView } from '@hive/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useModulesOff } from '@/lib/org-modules';
import { useCatalogItems } from './module-provided';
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

function catalogApp(item: CatalogItemView, configured: readonly AutomationIntegrationSummary[]): IntegrationApp {
  const integration = configured.find((app) => app.slug === item.slug);
  return { slug: item.slug, name: item.name, icon: item.icon, connected: integration ? isConnected(integration) : item.installed?.enabled === true };
}

export function useIntegrationApps(): { apps: IntegrationApp[]; anyToSetUp: boolean } {
  const { data: configured = [], off } = useIntegrations(true);
  const catalog = useCatalogItems('app').data ?? [];
  const offered = catalog.filter((item) => item.installable).map((item) => catalogApp(item, configured));
  const others = configured.filter((app) => !offered.some((o) => o.slug === app.slug)).map((app) => ({ slug: app.slug, name: app.name, icon: app.icon, connected: isConnected(app) }));
  const apps = [...offered, ...others].filter((app) => !off.has(`integrations-${app.slug}`)).sort((a, b) => Number(b.connected) - Number(a.connected));
  return { apps, anyToSetUp: configured.length > 0 };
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
