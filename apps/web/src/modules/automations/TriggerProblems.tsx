import { Link } from '@tanstack/react-router';
import { Badge } from '@/ui';
import { useIntegrations } from './api';
import { eventLabel, problemText, triggerProblems } from './trigger-events';
import { triggerEventMessages } from './trigger-events.messages';
import type { IntegrationSummary } from './types';

const { t } = triggerEventMessages;

export function TriggerProblems({ source, event, polling = false }: { source: string; event: string; polling?: boolean }) {
  const integrations = useIntegrations();
  const problems = triggerProblems(
    integrations.data?.find((i) => i.slug === source),
    event,
    polling,
  );
  if (problems.length === 0) return null;
  return (
    <div role="status" className="space-y-2 rounded-md border border-line bg-panel px-2.5 py-2 text-sm">
      <Badge tone="warning">{problems.some((p) => p.blocked) ? t('triggerBlocked') : t('triggerUnsure')}</Badge>
      <ul className="space-y-1 text-muted">
        {problems.map((p) => (
          <li key={p.text}>{p.text}</li>
        ))}
      </ul>
      <Link
        to="/settings"
        search={{ tab: 'automations-integrations' } as never}
        className="inline-flex min-h-control-sm items-center text-small text-link hover:underline pointer-coarse:min-h-control-md"
      >
        {t('openIntegrations')}
      </Link>
    </div>
  );
}

export function DeliveryProblems({ integration }: { integration: IntegrationSummary }) {
  const problems = integration.delivery?.problems ?? [];
  if (problems.length === 0) return null;
  return (
    <div className="space-y-1.5 text-xs">
      <p className="font-medium text-ink">{t('problemsTitle')}</p>
      <ul className="space-y-1.5">
        {problems.map((p) => (
          <li key={`${p.kind}:${p.name}`} className="text-muted">
            <span className="block">{problemText(p, integration.slug)}</span>
            <span className="block text-subtle">{t('affects', { triggers: p.triggers.map((e) => eventLabel(integration.slug, e)).join(', ') })}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
