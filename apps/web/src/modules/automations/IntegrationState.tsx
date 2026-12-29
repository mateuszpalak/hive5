import { Plug } from 'lucide-react';
import { slotEntries } from '@/shell';
import { Badge, type BadgeTone } from '@/ui';
import { integrationState, type IntegrationState } from './integration-logic';
import { settingsPanelMessages } from './settings-panel.messages';
import type { IntegrationSummary } from './types';

const STATE_TONE: Readonly<Record<IntegrationState, BadgeTone>> = { on: 'success', off: 'neutral', notSetUp: 'warning', unavailable: 'danger' };

export function IntegrationStateBadge({ integration }: { integration: IntegrationSummary }) {
  const { t } = settingsPanelMessages.useT();
  const state = integrationState(integration);
  return <Badge tone={STATE_TONE[state]}>{t(`state.${state}`)}</Badge>;
}

export function IntegrationMark({ integration }: { integration: IntegrationSummary }) {
  const Logo = slotEntries('catalog.icon')[0]?.component;
  if (Logo) return <Logo kind="app" slug={integration.slug} icon={integration.icon} size="sm" />;
  return (
    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-fill text-muted" aria-hidden>
      <Plug className="size-4" />
    </span>
  );
}
