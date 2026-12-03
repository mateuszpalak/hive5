import { useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Bot, Plus, Search, ShieldCheck, Sparkles } from 'lucide-react';
import { Badge, Button, Card, EmptyState, ILLUSTRATIONS, Input, PageHeader, Spinner, StatusText, agentStatus } from '@/ui';
import { useAgents, useApprovals } from './api';
import { ApprovalCard } from './ApprovalCard';
import { AgentAvatar, AgentStatusBadge } from './components';
import { PERMISSIONS, relativeTime } from './format';
import type { AgentDetails } from './types';
import { openNewAgent } from './team-templates';
import { AgentsTabs } from './tabs';
import { agentsMessages } from './messages';

const { t } = agentsMessages;

function AgentCard({ agent }: { agent: AgentDetails }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => void navigate({ to: '/agents/$agentId', params: { agentId: agent.id } })}
      className="group flex h-full flex-col gap-3 rounded-xl border border-border bg-surface p-4 text-left transition-colors hover:border-accent/60 hover:bg-surface-2/40 focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:outline-none"
    >
      <div className="flex items-start gap-3">
        <AgentAvatar agent={agent} size="lg" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{agent.name}</p>
          <p className="line-clamp-2 text-sm text-muted">{agent.role || agent.description || t('list.noRole')}</p>
          {agentStatus(agent) && (
            <p className="mt-1 flex text-sm text-fg">
              <StatusText status={agentStatus(agent)} />
            </p>
          )}
        </div>
        <AgentStatusBadge status={agent.status} />
      </div>
      {agent.traits.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {agent.traits.slice(0, 4).map((t) => (
            <Badge key={t}>{t}</Badge>
          ))}
        </div>
      )}
      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <span className="inline-flex items-center gap-1">
          <Sparkles className="size-3.5" />
          {agent.model}
        </span>
        <span className="inline-flex items-center gap-1">
          <ShieldCheck className="size-3.5" />
          {PERMISSIONS[agent.permissions].label}
        </span>
        {agent.skills.length > 0 && <span>{agent.skills.length} skill(i)</span>}
        {agent.source === 'marketplace' && <Badge>Marketplace</Badge>}
        <span className="ml-auto">{agent.lastRunAt ? t('list.lastRun', { when: relativeTime(agent.lastRunAt) }) : t('list.neverRan')}</span>
      </div>
    </button>
  );
}

export function AgentsPage() {
  const { data: agents, isLoading, error } = useAgents();
  const { data: approvals } = useApprovals();
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = agents ?? [];
    return q ? list.filter((a) => [a.name, a.role, a.description, ...a.traits].some((s) => s.toLowerCase().includes(q))) : list;
  }, [agents, query]);

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title={t('list.title')}
        description={t('list.description')}
        icon={<Bot />}
        actions={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => openNewAgent()}>
            {t('newAgent')}
          </Button>
        }
      />
      <AgentsTabs value="overview" />
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-6xl space-y-6 p-4 sm:p-6">
          {approvals && approvals.length > 0 && (
            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-muted uppercase">{t('list.waiting')}</h2>
              <div className="grid gap-3 lg:grid-cols-2">
                {approvals.map((a) => (
                  <ApprovalCard key={a.id} approval={a} showAgent />
                ))}
              </div>
            </section>
          )}

          {(agents?.length ?? 0) > 4 && (
            <div className="relative max-w-sm">
              <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-subtle" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('list.search')} className="pl-9" aria-label={t('list.searchLabel')} />
            </div>
          )}

          {isLoading ? (
            <div className="grid place-items-center py-16">
              <Spinner className="size-6" />
            </div>
          ) : error ? (
            <Card className="p-6 text-sm text-danger">{(error as Error).message}</Card>
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={<Bot />}
              {...(query ? {} : { illustration: ILLUSTRATIONS.bee, size: 'lg' as const })}
              title={query ? t('list.noMatch') : t('list.empty')}
              description={query ? t('list.noMatchHint') : t('list.emptyHint')}
              action={
                !query && (
                  <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => openNewAgent()}>
                    {t('newAgent')}
                  </Button>
                )
              }
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {filtered.map((agent) => (
                <AgentCard key={agent.id} agent={agent} />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
