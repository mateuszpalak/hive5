import { agentsResponseSchema } from '@hive/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { DashboardData } from '@hive/contracts';
import { api, useSession } from '@/shell';
import { Avatar, Card, CardHeader, cn, EmptyState, ILLUSTRATIONS } from '@/ui';
import { LocalSessionsSection } from './LocalSessions';
import { dashboardMessages } from './messages';
import './hive-alive.css';

/** readable warning text on the honey tint (≥ 4.5:1 in both themes) */
const WARN_TEXT = 'text-[color-mix(in_oklab,var(--color-warning)_80%,var(--color-fg))]';

/** "Agents working now": the hive comes alive while agents work: a felt bee drifts over the list. */
export function AgentsWidget({ data }: { data: DashboardData }) {
  const { t } = dashboardMessages.useT();
  const { org } = useSession();
  const items = data.counters.agents?.items ?? [];
  // the dashboard feed carries no avatars: borrow them (and slugs, for mascots) from the agent list
  const looks = useQuery({
    queryKey: ['dashboard', org.id, 'agent-looks'],
    queryFn: async () => (await api.get('/api/agents', agentsResponseSchema)).agents,
    enabled: items.length > 0,
    staleTime: 60_000,
  });
  const lookOf = new Map((looks.data ?? []).map((x) => [x.id, x]));
  const working = items.filter((a) => a.status === 'working').length;
  const blocked = items.length - working;
  return (
    <Card>
      <CardHeader title={t('widget.agents')} />
      {items.length === 0 ? (
        <EmptyState size="sm" illustration={ILLUSTRATIONS.hive} title={t('agents.restTitle')} description={t('agents.restHint')} />
      ) : (
        <>
          <div className="flex items-center gap-3 px-4 pt-3 pb-1">
            <span className="relative grid size-11 shrink-0 place-items-center rounded-full bg-accent-soft/70" aria-hidden>
              <img src={ILLUSTRATIONS.bee} alt="" draggable={false} className="hive-bee-drift h-8 w-auto drop-shadow-[0_3px_4px_rgb(120_53_15/0.2)] select-none" />
            </span>
            <p className="min-w-0 text-sm">
              <span className="font-semibold">{t('agents.busy')}</span>{' '}
              <span className="text-muted">
                {working > 0 && t('agents.working', { count: working })}
                {working > 0 && blocked > 0 && ' · '}
                {blocked > 0 && t('agents.waiting', { count: blocked })}
              </span>
            </p>
          </div>
          <ul className="p-1.5">
            {items.map((a) => {
              const busy = a.status === 'working';
              return (
                <li key={a.id}>
                  <Link
                    to={a.runId ? '/agents/runs/$runId' : '/agents/$agentId'}
                    params={a.runId ? { runId: a.runId } : { agentId: a.id }}
                    className="flex items-center gap-3 rounded-lg px-2.5 py-2 text-sm transition-colors hover:bg-surface-2"
                  >
                    <span className={cn('inline-flex rounded-[32%]', busy && 'hive-ring')}>
                      <Avatar kind="agent" name={a.name} src={lookOf.get(a.id)?.avatar ?? null} slug={lookOf.get(a.id)?.slug ?? null} size="sm" />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium">{a.name}</span>
                    {busy ? (
                      <span className="text-xs text-muted">{t('agents.workingNow')}</span>
                    ) : (
                      <span className={cn('rounded-full bg-accent-soft px-2 py-0.5 text-xs font-medium', WARN_TEXT)}>{t('agents.waitingForYou')}</span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <LocalSessionsSection />
      <LocalSessionsSection source="orca" />
      <LocalSessionsSection source="rex" />
    </Card>
  );
}
