import { automationIntegrationsResponseSchema } from '@hive/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useModulesOff } from '@/lib/org-modules';
import { useSession } from './session';

export type IntegrationSlug = 'github' | 'linear' | 'sentry';
export type IntegrationState = 'connected' | 'not_connected' | 'unknown';

export const INTEGRATIONS_TAB = 'automations-integrations';

export function useIntegrationStates(enabled = true): (slug: IntegrationSlug) => IntegrationState {
  const { org } = useSession();
  const off = useModulesOff();
  const readable = !off.has('automations');
  const { data } = useQuery({
    queryKey: ['core', 'integration-states', org.id],
    queryFn: async () => (await api.get('/api/automations/integrations', automationIntegrationsResponseSchema)).integrations,
    enabled: enabled && readable,
  });
  return (slug) => {
    if (off.has(`integrations-${slug}`)) return 'not_connected';
    if (!data) return 'unknown';
    const app = data.find((i) => i.slug === slug);
    return app?.available && app.configured && app.enabled ? 'connected' : 'not_connected';
  };
}
