import { useEffect, useMemo } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { SteerBox } from './RunWhere';
import { useBreadcrumbTail, useSession } from '@/shell';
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

const { t } = runMessages;

export function RunPage() {
  const { runId } = useParams({ strict: false }) as { runId: string };
  const navigate = useNavigate();
  const { user, hasRole } = useSession();
  const query = useRun(runId);
  const seen = useMarkSeen();
  const { participant, activity, rows, events, transcript } = useLiveRun(runId, query);
  const review = useRunPageReview(runId, participant);
  const [view, changeView] = useRunView(runId);
  const data = query.data;
  const pending = useMemo(() => new Map((data?.approvals ?? []).map((a) => [a.id, a])), [data?.approvals]);
  const status = transcript.status && ['succeeded', 'failed', 'cancelled'].includes(transcript.status) ? transcript.status : (data?.run.status ?? 'queued');
  const active = status === 'queued' || status === 'running' || status === 'blocked' || status === 'waiting_for_runner';
  const { scroller, onScroll } = useStickToBottom(transcript.items.length, events.length);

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
  if (query.error || !data) return <EmptyState className="h-full" title={t('page.notFound')} description={(query.error as Error | null)?.message} />;

  const { run, agent } = data;
  const canCancel = active && (run.actingUserId === user.id || run.executorUserId === user.id || hasRole('admin'));
  const onBack = () => (agent ? void navigate({ to: '/agents/$agentId', params: { agentId: agent.id } }) : void navigate({ to: '/agents' }));
  if (run.privateView) return <PrivateRun run={run} agent={agent} status={status} active={active} onBack={onBack} stop={canCancel ? <StopButton runId={run.id} /> : null} />;
  const usage = transcript.usage ?? run.usage;
  const showReview = view === 'review' && review !== null;
  const showChanges = view === 'changes' && data.worktree === true;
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

      <RunBanners run={run} approvals={data.approvals} status={status} column={column} isStarter={run.actingUserId === user.id} canAct={run.actingUserId === user.id || hasRole('admin')} />

      <RunBody
        run={run}
        status={status}
        active={active}
        worktree={data.worktree}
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
      {(status === 'running' || status === 'blocked') && run.actingUserId === user.id && (run.runner.startsWith('device:') || run.runtime === 'core') && <SteerBox runId={run.id} className={column} />}
      <RunContinueBox run={run} status={status} className={column} />
    </div>
  );
}
