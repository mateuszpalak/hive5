import { useEffect, useMemo } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { SteerBox } from './RunWhere';
import { ModuleSlot, useBreadcrumbTail, useMediaQuery, useSession } from '@/shell';
import { cn, EmptyState, Spinner } from '@/ui';
import { useMarkSeen, useRun } from './api';
import { AgentAvatar, RunStatusBadge } from './components';
import { duration, formatUsage, relativeTime, runTitle } from './format';
import { useRunPageReview } from './review/ReviewCards';
import { runMessages } from './run.messages';
import { RunContinueBox } from './continue-run';
import { PrivateRun, RunHeader } from './run/RunHeader';
import { RunActions, RunFacts, StopButton } from './run/RunHeaderParts';
import { RunBanners } from './run/RunBanners';
import { RunBody } from './run/RunBody';
import { useLiveRun, useStickToBottom } from './run/use-live-run';
import { useRunView } from './run/use-run-view';
import { WorktreePanel } from './review/WorktreePanel';
import { isRunActive, isRunTerminal, optionalErrorMessage } from '@hive/contracts';

const { t } = runMessages;

const CHANGES_PANE_QUERY = '(min-width: 1280px)';

export function RunPage() {
  const { runId } = useParams({ strict: false }) as { runId: string };
  const navigate = useNavigate();
  const { user, hasRole } = useSession();
  const query = useRun(runId);
  const seen = useMarkSeen();
  const { participant, activity, rows, transcript } = useLiveRun(runId, query);
  const review = useRunPageReview(runId, participant);
  const [view, changeView] = useRunView(runId);
  const wide = useMediaQuery(CHANGES_PANE_QUERY);
  const data = query.data;
  const pending = useMemo(() => new Map((data?.approvals ?? []).map((a) => [a.id, a])), [data?.approvals]);
  const status = transcript.status && isRunTerminal(transcript.status) ? transcript.status : (data?.run.status ?? 'queued');
  const active = isRunActive(status);
  const { scroller, onScroll } = useStickToBottom(transcript);

  const agentId = data?.agent?.id;
  useEffect(() => {
    if (agentId && !active && data?.agent?.status === 'done') seen.mutate(agentId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, active]);
  const runAgent = data?.agent;
  useBreadcrumbTail(...(data ? [...(runAgent ? [{ label: runAgent.name, to: '/agents/$agentId', params: { agentId: runAgent.id } }] : []), runTitle(data.run, 60)] : [null]));

  if (query.isLoading)
    return (
      <div className="grid h-full place-items-center">
        <Spinner className="size-6" />
      </div>
    );
  if (query.error || !data) return <EmptyState className="h-full" title={t('page.notFound')} description={optionalErrorMessage(query.error)} />;

  const { run, agent } = data;
  const canCancel = active && (run.actingUserId === user.id || run.executorUserId === user.id || hasRole('admin'));
  const onBack = () => (agent ? void navigate({ to: '/agents/$agentId', params: { agentId: agent.id } }) : void navigate({ to: '/agents' }));
  if (run.privateView) return <PrivateRun run={run} agent={agent} status={status} active={active} onBack={onBack} stop={canCancel ? <StopButton runId={run.id} /> : null} />;
  const usage = transcript.usage ?? run.usage;
  const showReview = view === 'review' && review !== null;
  const changesPane = wide && data.worktree === true;
  const showChanges = view === 'changes' && data.worktree === true && !changesPane;
  const wideView = showReview || showChanges;

  const column = cn('mx-auto w-full px-4 sm:px-6', wideView ? 'max-w-6xl' : 'max-w-4xl');

  return (
    <div className="flex h-full flex-col">
      <RunHeader
        className={column}
        onBack={onBack}
        avatar={agent && <AgentAvatar agent={agent} size="sm" withStatus live runId={active ? run.id : null} />}
        title={runTitle(run)}
        meta={
          <>
            {agent ? (
              <Link to="/agents/$agentId" params={{ agentId: agent.id }} className="text-ink hover:underline">
                {agent.name}
              </Link>
            ) : (
              t('agent')
            )}
            <span className="font-mono text-xs tabular-nums">
              {' · '}
              {relativeTime(run.startedAt)} · {duration(run.startedAt, run.finishedAt)}
              {usage ? ` · ${formatUsage(usage)}` : ''}
            </span>
          </>
        }
        actions={
          <>
            <RunStatusBadge status={status} queued={run.runnerWaitReason === 'busy'} />
            <RunActions run={run} status={status} active={active} canCancel={canCancel} />
          </>
        }
      >
        <RunFacts run={run} noRepository={data.noRepository} />
      </RunHeader>

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <RunBanners run={run} approvals={data.approvals} status={status} column={column} isStarter={run.actingUserId === user.id} canAct={run.actingUserId === user.id || hasRole('admin')} />
          <ModuleSlot name="agents.run.environment" props={{ runId: run.id, active, className: column }} />

          <ModuleSlot name="run.panel" props={{ runId: run.id, className: column }} />
          <RunBody
            run={run}
            status={status}
            active={active}
            worktree={data.worktree}
            changesPane={changesPane}
            restrictions={data.restrictions ?? []}
            view={view}
            changeView={changeView}
            review={review}
            rows={rows}
            activityLoading={activity.isLoading}
            transcript={transcript}
            pending={pending}
            approvalsOnTop={status === 'blocked' && data.approvals.length > 0}
            column={column}
            scroller={scroller}
            onScroll={onScroll}
          />
          {(status === 'running' || status === 'blocked') && run.actingUserId === user.id && (run.runner.startsWith('device:') || run.runtime === 'core') && (
            <SteerBox runId={run.id} className={column} />
          )}
          <RunContinueBox run={run} status={status} className={column} />
        </div>
        {changesPane && (
          <aside aria-label={t('view.changes')} className="w-[460px] shrink-0 overflow-y-auto border-l border-line bg-panel p-4 scrollbar-thin" data-testid="run-changes-pane">
            <WorktreePanel run={{ ...run, status }} mode="unified" stacked />
          </aside>
        )}
      </div>
    </div>
  );
}
