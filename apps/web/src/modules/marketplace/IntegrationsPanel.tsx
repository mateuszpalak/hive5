import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ChevronRight, Plug } from 'lucide-react';
import { Badge, Card, CardHeader, EmptyState, Spinner, cn } from '@/ui';
import { useInstallations } from './api';
import { ItemIcon } from './components';
import { SettingsForm } from './SettingsForm';

/** Settings → „Integracje”: configuration of installed apps and providers. */
export function IntegrationsPanel() {
  const q = useInstallations();
  const [open, setOpen] = useState<string | null>(null);
  if (q.isLoading) return <Spinner />;
  const apps = (q.data ?? []).filter((i) => i.kind === 'app' || i.kind === 'provider');
  return (
    <Card>
      <CardHeader
        title="Integracje"
        description="Ustawienia zainstalowanych aplikacji. Sekrety są szyfrowane i nigdy nie są wyświetlane."
        actions={
          <Link to="/marketplace" search={{ tab: 'app' }} className="text-sm text-info hover:underline">
            Dodaj z marketplace
          </Link>
        }
      />
      {apps.length === 0 ? (
        <EmptyState icon={<Plug />} title="Brak zainstalowanych aplikacji" description="Zainstaluj GitHub, Linear lub Sentry w marketplace." />
      ) : (
        <ul className="divide-y divide-border">
          {apps.map((i) => {
            const key = `${i.kind}:${i.slug}`;
            const expanded = open === key;
            return (
              <li key={key}>
                <button type="button" onClick={() => setOpen(expanded ? null : key)} aria-expanded={expanded} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2">
                  <ItemIcon kind={i.kind} icon={i.icon} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{i.name}</span>
                    <span className="block text-xs text-muted">
                      <span className="font-mono">{i.version}</span>
                      {i.secretsSet.length > 0 ? ` · sekrety: ${i.secretsSet.length}` : ''}
                    </span>
                  </span>
                  {!i.enabled && <Badge>Wyłączona</Badge>}
                  {i.updateAvailable && <Badge tone="warning">Aktualizacja {i.latestVersion}</Badge>}
                  <ChevronRight className={cn('size-4 text-muted transition-transform', expanded && 'rotate-90')} />
                </button>
                {expanded && (
                  <div className="border-t border-border bg-surface-2/30 px-4 py-4">
                    <SettingsForm kind={i.kind} slug={i.slug} canTest={i.kind === 'app'} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
