import { Link } from '@tanstack/react-router';
import type { DashboardData } from '@hive/contracts';
import { cn } from '@/ui';
import { homeMessages } from './home.messages';
import { HomeDot, HomeEmpty, HomeSection } from './HomeSection';
import { LocalSessionsSection } from './LocalSessions';

export function AgentsWidget({ data }: { data: DashboardData }) {
  const { t } = homeMessages.useT();
  const items = data.counters.agents?.items ?? [];
  return (
    <div className="flex flex-col gap-6">
      <HomeSection title={t('live.title')} extra={items.length > 0 ? <span className="text-xs text-muted">{t('live.count', { count: items.length })}</span> : undefined}>
        {items.length === 0 ? (
          <HomeEmpty>{t('live.nothing')}</HomeEmpty>
        ) : (
          <ul>
            {items.map((a) => {
              const busy = a.status === 'working';
              return (
                <li key={a.id} className="border-b border-line">
                  <Link
                    {...(a.runId ? { to: '/agents/runs/$runId', params: { runId: a.runId } } : { to: '/agents/$agentId', params: { agentId: a.id } })}
                    className="block rounded-xs py-2.5 hover:bg-selected"
                  >
                    <span className="flex items-center gap-2">
                      <HomeDot className={busy ? 'bg-working' : 'bg-honey'} />
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">{a.name}</span>
                    </span>
                    <span className={cn('mt-0.5 block pl-4 text-small', busy ? 'text-muted' : 'text-on-waiting')}>{busy ? t('live.working') : t('live.waiting')}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </HomeSection>
      <LocalSessionsSection />
      <LocalSessionsSection source="orca" />
      <LocalSessionsSection source="rex" />
    </div>
  );
}
