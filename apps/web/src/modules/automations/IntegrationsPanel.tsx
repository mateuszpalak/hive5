import { useNavigate } from '@tanstack/react-router';
import { ChevronRight, Plug, Store } from 'lucide-react';
import { errorMessage } from '@hive/contracts';
import { SettingsPageAction, compareText } from '@/shell';
import { Button, ListEmpty, ListGroup, ListRow, ListSection, SkeletonList } from '@/ui';
import { useIntegrations } from './api';
import { connectMessages } from './connect/connect.messages';
import { CONNECT_SERVICES } from './connect/services';
import { useIntegrationWizard } from './connect/use-integration-wizard';
import { DeliveryBadge } from './DeliveryPanel';
import { IntegrationMark, IntegrationStateBadge } from './IntegrationState';
import { integrationState } from './integration-logic';
import { automationsMessages } from './messages';

const { t: tr } = automationsMessages;

export function IntegrationsPanel() {
  const integrations = useIntegrations();
  const navigate = useNavigate();
  const { connectable, canConnect, start, wizard } = useIntegrationWizard();
  if (integrations.isLoading) return <SkeletonList rows={2} heading={false} />;
  if (integrations.isError)
    return (
      <ListEmpty title={tr('couldNotLoadTheIntegrations')} icon={<Plug />}>
        {errorMessage(integrations.error)}
      </ListEmpty>
    );
  const list = [...(integrations.data ?? [])].sort((a, b) => Number(b.available) - Number(a.available) || compareText(a.name, b.name));
  const connectButtons = connectable
    .filter((slug) => !list.some((i) => i.slug === slug))
    .map((slug) => (
      <Button key={slug} variant="secondary" onClick={() => start(slug)}>
        {connectMessages.t('connectName', { name: CONNECT_SERVICES[slug].name })}
      </Button>
    ));
  return (
    <ListSection title={tr('installedTitle')} description={tr('installedIntegrationsGiveAgentsTools')}>
      <SettingsPageAction>
        {list.length > 0 && connectButtons}
        <Button variant={list.length === 0 ? 'primary' : 'secondary'} icon={<Store className="size-4" />} onClick={() => void navigate({ to: '/marketplace', search: { tab: 'app' } as never })}>
          {tr('browseIntegrationsInTheMarketplace')}
        </Button>
      </SettingsPageAction>
      {list.length === 0 ? (
        <ListEmpty title={tr('noIntegrationsInstalled')} icon={<Plug />} action={connectButtons.length > 0 ? connectButtons : undefined}>
          {tr('installAnAppGithubSentry')}
        </ListEmpty>
      ) : (
        <ListGroup aria-label={tr('installedTitle')}>
          {list.map((i) => (
            <ListRow
              key={i.slug}
              {...(integrationState(i) === 'notSetUp' && canConnect(i.slug)
                ? { onClick: () => canConnect(i.slug) && start(i.slug), label: connectMessages.t('connectName', { name: i.name }) }
                : { to: '/settings', search: { tab: 'automations-integrations', integration: i.slug } })}
              leading={<IntegrationMark integration={i} />}
              title={i.name}
              description={i.description}
              meta={
                <span className="flex flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-2">
                  <IntegrationStateBadge integration={i} />
                  {i.available && i.configured && i.enabled && <DeliveryBadge delivery={i.delivery} />}
                  <ChevronRight className="hidden size-4 text-subtle sm:block" aria-hidden />
                </span>
              }
            />
          ))}
        </ListGroup>
      )}
      {wizard}
    </ListSection>
  );
}
