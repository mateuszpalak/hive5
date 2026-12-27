import { useEffect, useState } from 'react';
import { useParams } from '@tanstack/react-router';
import { Bot, Power, PowerOff } from 'lucide-react';
import { errorMessage, optionalErrorMessage } from '@hive/contracts';
import { useBreadcrumbTail, useSession } from '@/shell';
import { Button, EmptyState, Spinner, toast } from '@/ui';
import { useAgent, useAgentRuns, useApprovals, useMarkSeen, useSetAgentDisabled } from './api';
import { AgentProposals } from './learning';
import { ApprovalCard } from './ApprovalCard';
import { PendingAccessCard } from './PendingAccessCard';
import { AgentSetupCard } from './AgentSetup';
import { relativeTime } from './format';
import { AgentHeader } from './agent/AgentHeader';
import { AgentInspector } from './agent/AgentInspector';
import { StartRun } from './agent/StartRun';
import { WorkHistory } from './agent/WorkHistory';
import { profileMessages } from './profile.messages';

const { t: tr } = profileMessages;

export function AgentPage() {
  const { agentId } = useParams({ strict: false }) as { agentId: string };
  const { data, isLoading, error } = useAgent(agentId);
  const { user, hasRole, project } = useSession();
  const runs = useAgentRuns(agentId, project?.id);
  const toggle = useSetAgentDisabled();
  const setDisabled = (disabled: boolean) =>
    toggle.mutate(
      { agentId, disabled },
      {
        onSuccess: (a) => toast.success(disabled ? tr('page.disabled', { name: a.name }) : tr('page.enabled', { name: a.name })),
        onError: (err) => toast.error(disabled ? tr('page.disableFailed') : tr('page.enableFailed'), { description: errorMessage(err) }),
      },
    );
  const { data: approvals } = useApprovals();
  const seen = useMarkSeen();
  const [taskFocus, setTaskFocus] = useState(0);
  const agent = data?.agent;
  useBreadcrumbTail(agent?.name);

  const status = agent?.status;
  const turn = agent?.turn;
  useEffect(() => {
    if (agentId && status === 'done') seen.mutate(agentId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, status, turn]);

  if (isLoading)
    return (
      <div className="grid h-full place-items-center">
        <Spinner className="size-6" />
      </div>
    );
  if (error || !agent) return <EmptyState className="h-full" icon={<Bot />} title={tr('page.notFound')} description={optionalErrorMessage(error) ?? tr('page.maybeDeleted')} />;

  const pending = (approvals ?? []).filter((a) => a.agentId === agent.id);
  const list = runs.data ?? (project ? [] : data.runs);
  const activeRunId = [...list, ...data.runs].find((r) => r.status === 'running' || r.status === 'blocked')?.id ?? null;
  const canManage = (agent.ownerId ?? agent.authorId) === user.id || hasRole('admin');

  return (
    <div className="flex h-full flex-col overflow-y-auto xl:overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col xl:flex-row">
        <div className="min-w-0 xl:flex-1 xl:overflow-y-auto">
          <AgentHeader
            agent={agent}
            canManage={canManage}
            waiting={pending.length > 0 || agent.status === 'blocked'}
            activeRunId={activeRunId}
            busy={toggle.isPending}
            onToggle={(on) => setDisabled(!on)}
          />
          <div className="mx-auto w-full max-w-6xl space-y-6 p-4 sm:p-6 xl:px-8">
            {agent.disabledAt && (
              <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-line-strong px-3 py-2.5 text-sm">
                <PowerOff className="size-4 shrink-0 text-muted" aria-hidden />
                <p className="min-w-0 flex-1">
                  {tr('page.disabledSince', { when: relativeTime(agent.disabledAt) })}
                  {!canManage && tr('page.ownerCanEnable')}
                </p>
                {canManage && (
                  <Button size="sm" variant="secondary" icon={<Power className="size-3.5" />} loading={toggle.isPending} onClick={() => setDisabled(false)}>
                    {tr('page.enable')}
                  </Button>
                )}
              </div>
            )}
            <PendingAccessCard agent={agent} />
            {(pending.length > 0 || canManage) && (
              <div className="space-y-3 empty:hidden">
                {pending.map((a) => (
                  <ApprovalCard key={a.id} approval={a} />
                ))}
                <AgentProposals agent={agent} canManage={canManage} />
                {canManage && <AgentSetupCard agent={agent} onFirstTask={() => setTaskFocus((n) => n + 1)} />}
              </div>
            )}
            <StartRun agent={agent} focusSignal={taskFocus} />
            <WorkHistory runs={list} projectName={project?.name ?? null} />
          </div>
        </div>
        <aside aria-labelledby="agent-profile-heading" className="min-w-0 border-t border-line bg-panel p-4 sm:p-6 xl:w-80 xl:shrink-0 xl:overflow-y-auto xl:border-t-0 xl:border-l xl:p-5">
          <h2 id="agent-profile-heading" className="sr-only">
            {tr('page.profile')}
          </h2>
          <div className="mx-auto w-full max-w-6xl xl:max-w-none">
            <AgentInspector agent={agent} canManage={canManage} />
          </div>
        </aside>
      </div>
    </div>
  );
}
