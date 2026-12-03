import { useMemo, useState } from 'react';
import { Bot, Plus, Search } from 'lucide-react';
import { Button, Card, EmptyState, ILLUSTRATIONS, Input, PageHeader, Spinner } from '@/ui';
import { useAgents, useApprovals } from './api';
import { ApprovalCard } from './ApprovalCard';
import { AgentGroups } from './AgentGroups';
import { openNewAgent } from './team-templates';
import { AgentsTabs } from './tabs';
import { agentsMessages } from './messages';

const { t } = agentsMessages;

export function AgentsPage() {
  const { data: agents, isLoading, error } = useAgents();
  const { data: approvals } = useApprovals();
  const [query, setQuery] = useState('');
  const pending = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of approvals ?? []) m.set(a.agentId, (m.get(a.agentId) ?? 0) + 1);
    return m;
  }, [approvals]);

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

          {isLoading ? (
            <div className="grid place-items-center py-16">
              <Spinner className="size-6" />
            </div>
          ) : error ? (
            <Card className="p-6 text-sm text-danger">{(error as Error).message}</Card>
          ) : !agents?.length ? (
            <EmptyState
              icon={<Bot />}
              illustration={ILLUSTRATIONS.bee}
              size="lg"
              title={t('list.empty')}
              description={t('list.emptyHint')}
              action={
                <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => openNewAgent()}>
                  {t('newAgent')}
                </Button>
              }
            />
          ) : (
            <AgentGroups
              agents={agents}
              pending={pending}
              query={query}
              toolbar={
                agents.length > 4 && (
                  <div className="relative max-w-sm">
                    <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-subtle" />
                    <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('list.search')} className="pl-9" aria-label={t('list.searchLabel')} />
                  </div>
                )
              }
              noMatch={<EmptyState icon={<Bot />} title={t('list.noMatch')} description={t('list.noMatchHint')} />}
            />
          )}
        </div>
      </div>
    </div>
  );
}
