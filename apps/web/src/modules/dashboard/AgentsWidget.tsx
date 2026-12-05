import { agentsResponseSchema } from '@hive/contracts';
import { useQuery } from '@tanstack/react-query';
import { Bot } from 'lucide-react';
import type { DashboardData } from '@hive/contracts';
import { api, useSession } from '@/shell';
import { Avatar, Badge, ListEmpty, ListGroup, ListRow, ListSection } from '@/ui';
import { LocalSessionsSection } from './LocalSessions';
import { dashboardMessages } from './messages';

/**
 * "Agents working now": a flat section with a grouped list (D69). Each agent's state is a chip (D15):
 * working is the blue dot, waiting for me the amber hand. A list shows still bees (docs/DESIGN.md
 * "The living mascot"); the agent's own page is where its bee moves.
 */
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
    <div className="space-y-6">
      <ListSection
        title={t('widget.agents')}
        description={
          items.length > 0 ? (
            <span className="tabular-nums">
              {t('agents.busy')} {working > 0 && t('agents.working', { count: working })}
              {working > 0 && blocked > 0 && ' · '}
              {blocked > 0 && t('agents.waiting', { count: blocked })}
            </span>
          ) : undefined
        }
      >
        {items.length === 0 ? (
          <ListEmpty icon={<Bot />}>
            <span className="font-medium text-fg">{t('agents.restTitle')}</span> {t('agents.restHint')}
          </ListEmpty>
        ) : (
          <ListGroup>
            {items.map((a) => {
              const busy = a.status === 'working';
              return (
                <ListRow
                  key={a.id}
                  {...(a.runId ? { to: '/agents/runs/$runId', params: { runId: a.runId } } : { to: '/agents/$agentId', params: { agentId: a.id } })}
                  leading={<Avatar kind="agent" name={a.name} src={lookOf.get(a.id)?.avatar ?? null} slug={lookOf.get(a.id)?.slug ?? null} size="sm" />}
                  title={a.name}
                  meta={busy ? <Badge tone="info">{t('agents.workingNow')}</Badge> : <Badge tone="waiting">{t('agents.waitingForYou')}</Badge>}
                />
              );
            })}
          </ListGroup>
        )}
      </ListSection>
      <LocalSessionsSection />
      <LocalSessionsSection source="orca" />
      <LocalSessionsSection source="rex" />
    </div>
  );
}
