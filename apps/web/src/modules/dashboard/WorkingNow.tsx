import { useRef } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { DashboardAgentItem } from '@hive/contracts';
import { useAgentList } from '@/shell';
import { Avatar, Badge, useListMotion } from '@/ui';
import { homeMessages } from './home.messages';
import { HomeSection } from './HomeSection';

export function WorkingNow({ agents }: { agents: DashboardAgentItem[] }) {
  const { t } = homeMessages.useT();
  const navigate = useNavigate();
  const known = useAgentList().data;
  const working = agents.filter((a) => a.status === 'working');
  const cards = useRef<HTMLUListElement>(null);
  useListMotion(cards);
  if (working.length === 0) return null;
  return (
    <HomeSection title={t('working.title')} extra={<span className="text-sm text-muted">{t('working.count', { count: working.length })}</span>}>
      <ul ref={cards} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {working.map((a) => {
          const agent = known?.find((x) => x.id === a.id);
          return (
            <li key={a.id}>
              <button
                type="button"
                onClick={() => void navigate(a.runId ? { to: '/agents/runs/$runId', params: { runId: a.runId } } : { to: '/agents/$agentId', params: { agentId: a.id } })}
                className="flex w-full min-w-0 items-center gap-3 rounded-xl border border-line p-3.5 text-left transition-colors hover:border-line-strong hover:bg-selected focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
              >
                <Avatar kind="agent" name="" src={agent?.avatar ?? null} slug={agent?.slug ?? null} size="lg" mood="working" />
                <span className="min-w-0 flex-1 space-y-1">
                  <span className="block truncate text-sm font-medium text-ink">{a.name}</span>
                  <Badge tone="working">{t('working.state')}</Badge>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </HomeSection>
  );
}
