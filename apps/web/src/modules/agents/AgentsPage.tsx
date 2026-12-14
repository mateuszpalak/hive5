import { useMemo, useState } from 'react';
import { Bot, Plus } from 'lucide-react';
import { Badge, Button, EmptyState, ErrorState, ListEmpty, PageHeader, SkeletonList } from '@/ui';
import { useAgents, useApprovals } from './api';
import { ApprovalCard } from './ApprovalCard';
import { AgentGroups } from './AgentGroups';
import { openNewAgent } from './team-templates';
import { AgentsTabs } from './tabs';
import { agentsMessages } from './messages';

const { t } = agentsMessages;

export function AgentsPage() {
  const { data: agents, isLoading, error, refetch, isRefetching } = useAgents();
  const { data: approvals } = useApprovals();
  const [query, setQuery] = useState('');
  const pending = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of approvals ?? []) m.set(a.agentId, (m.get(a.agentId) ?? 0) + 1);
    return m;
  }, [approvals]);
  const waiting = approvals && approvals.length > 0 && (
    <section className="space-y-2.5">
      <h2 className="flex items-center gap-2 font-semibold">
        {t('list.waiting')}
        <Badge tone="waiting">{approvals.length}</Badge>
      </h2>
      <div className="grid gap-3 lg:grid-cols-2">
        {approvals.map((a) => (
          <ApprovalCard key={a.id} approval={a} showAgent />
        ))}
      </div>
    </section>
  );

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title={t('list.title')}
        description={t('list.description')}
        actions={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => openNewAgent()}>
            {t('newAgent')}
          </Button>
        }
      />
      <AgentsTabs value="overview" />
      {agents?.length ? (
        <AgentGroups
          agents={agents}
          pending={pending}
          query={query}
          onQueryChange={setQuery}
          lead={waiting}
          noMatch={<ListEmpty icon={<Bot />}>{`${t('list.noMatch')}. ${t('list.noMatchHint')}`}</ListEmpty>}
        />
      ) : (
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-6xl space-y-6 p-4 sm:p-6">
            {waiting}
            {isLoading ? (
              <SkeletonList className="py-2" />
            ) : error ? (
              <ErrorState title={t('list.loadFailed')} error={error} retrying={isRefetching} onRetry={() => void refetch()} />
            ) : (
              <EmptyState
                icon={<Bot />}
                title={t('list.empty')}
                description={t('list.emptyHint')}
                hint={t('list.emptyGuide')}
                action={
                  <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => openNewAgent()}>
                    {t('newAgent')}
                  </Button>
                }
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
