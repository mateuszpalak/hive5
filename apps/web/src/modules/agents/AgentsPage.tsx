import { useMemo, useState } from 'react';
import { Bot, Plus } from 'lucide-react';
import { Button, EmptyState, ErrorState, ListEmpty, PageHeader, SkeletonList } from '@/ui';
import { useAgents, useAgentWork, useApprovals } from './api';
import { AgentGroups } from './AgentGroups';
import { AgentsAtWork } from './AgentsAtWork';
import { ApprovalCard } from './ApprovalCard';
import { atWorkGroups, idleAgents } from './at-work';
import { openNewAgent } from './team-templates';
import { AgentsTabs } from './tabs';
import { agentsMessages } from './messages';
import { workMessages } from './work.messages';

const { t } = agentsMessages;

export function AgentsPage() {
  const { data: agents, isLoading, error, refetch, isRefetching } = useAgents();
  const work = useAgentWork();
  const { data: approvals } = useApprovals();
  const [query, setQuery] = useState('');
  const groups = useMemo(() => atWorkGroups(work.data ?? [], agents ?? [], query), [work.data, agents, query]);
  const idle = useMemo(() => idleAgents(agents ?? [], work.data ?? []), [agents, work.data]);
  const withoutRow = work.isError ? (approvals ?? []).filter((a) => !work.data?.some((w) => w.runId === a.runId)) : [];
  const loading = isLoading || work.isLoading;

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
      {agents?.length && !loading ? (
        <AgentGroups
          agents={idle}
          belowWork={groups.length > 0}
          query={query}
          onQueryChange={setQuery}
          lead={
            <>
              {work.isError && (
                <p role="status" className="flex flex-wrap items-center gap-2 text-sm text-muted">
                  {workMessages.t('loadFailed')}
                  <Button size="sm" variant="secondary" loading={work.isRefetching} onClick={() => void work.refetch()}>
                    {workMessages.t('retry')}
                  </Button>
                </p>
              )}
              {withoutRow.map((a) => (
                <ApprovalCard key={a.id} approval={a} />
              ))}
              {groups.length > 0 && <AgentsAtWork groups={groups} approvals={approvals ?? []} />}
            </>
          }
          noMatch={groups.length === 0 && <ListEmpty icon={<Bot />}>{`${t('list.noMatch')}. ${t('list.noMatchHint')}`}</ListEmpty>}
        />
      ) : (
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-6xl space-y-6 p-4 sm:p-6">
            {loading ? (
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
