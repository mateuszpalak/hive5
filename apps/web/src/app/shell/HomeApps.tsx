import { useCallback } from 'react';
import { Link } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Plug } from 'lucide-react';
import { useWsEvent } from '@/lib/hooks';
import { slotEntries } from '@/lib/slots';
import { cn } from '@/ui';
import { shellMessages } from '../messages';
import { useSession } from '../session';
import { INTEGRATIONS_TAB, integrationStatesKey, useIntegrationApps, type IntegrationApp } from '../use-integration-states';

const MAX_LOGOS = 3;

function AppLogos({ apps }: { apps: readonly IntegrationApp[] }) {
  const Logo = slotEntries('catalog.icon')[0]?.component;
  if (!Logo) return <Plug className="size-4 shrink-0 text-subtle" aria-hidden />;
  const anyConnected = apps.some((app) => app.connected);
  return (
    <span aria-hidden className="flex shrink-0 -space-x-1">
      {apps.slice(0, MAX_LOGOS).map((app) => (
        <span key={app.slug} data-app-logo={app.slug} className={cn('grid rounded-sm bg-panel ring-2 ring-panel', anyConnected && !app.connected && 'grayscale [&>*]:opacity-50')}>
          <Logo kind="app" slug={app.slug} icon={app.icon} size="xs" />
        </span>
      ))}
    </span>
  );
}

function useAppsRefresh() {
  const { org } = useSession();
  const qc = useQueryClient();
  const refresh = useCallback(() => void qc.invalidateQueries({ queryKey: integrationStatesKey(org.id) }), [qc, org.id]);
  useWsEvent('marketplace.installed', refresh);
  useWsEvent('marketplace.uninstalled', refresh);
  useWsEvent('marketplace.settings.updated', refresh);
}

export function HomeApps({ className }: { className?: string }) {
  const { t } = shellMessages.useT();
  const { hasRole } = useSession();
  const { apps, anyToSetUp } = useIntegrationApps();
  useAppsRefresh();
  if (!apps.length) return null;
  const connected = apps.filter((app) => app.connected);
  const target = anyToSetUp && hasRole('admin') ? { to: '/settings', search: { tab: INTEGRATIONS_TAB } } : { to: '/marketplace', search: { tab: 'app' } };
  const title = apps.map((app) => t(app.connected ? 'apps.on' : 'apps.off', { name: app.name })).join('\n');
  return (
    <Link
      to={target.to as never}
      search={target.search as never}
      title={title}
      data-home-apps
      className={cn(
        'group flex min-h-10 items-center gap-2.5 text-sm text-muted transition-colors hover:bg-selected hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset motion-reduce:transition-none pointer-coarse:min-h-touch',
        className,
      )}
    >
      <AppLogos apps={apps} />
      <span className="min-w-0 flex-1 truncate">{connected.length ? t('apps.connected', { count: connected.length }) : t('apps.connect')}</span>
      <ChevronRight className="size-4 shrink-0 text-subtle" aria-hidden />
    </Link>
  );
}
