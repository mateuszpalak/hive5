import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { isRunActive, isRunTerminal, optionalErrorMessage, type AgentRunDetails, type Id } from '@hive/contracts';
import { useBreadcrumbTail, useSession } from '@/shell';
import { cn, EmptyState, Spinner, Tabs } from '@/ui';
import { useMarkSeen, useRun } from './api';
import { AgentAvatar, RunStatusBadge } from './components';
import { duration, formatUsage, relativeTime, runTitle } from './format';
import { commentDomId } from './review/DiffComments';
import { ResultReviewPanel } from './review/ResultReviewPanel';
import { useRunPageReview } from './review/ReviewCards';
import { WorktreePanel } from './review/WorktreePanel';
import { runMessages } from './run.messages';
import { NextStep } from './run/NextStep';
import { pageMessages } from './run/page.messages';
import { RunDetails } from './run/RunDetails';
import { PrivateRun, RunHeader, RunMenu, useCanHandOff } from './run/RunHeader';
import { RunPayer, StopButton } from './run/RunHeaderParts';
import { RunMessage } from './run/RunMessage';
import { RunWork } from './run/RunWork';
import { scrollToWhenShown } from './run/scroll-to';
import { useLiveRun, useStickToBottom } from './run/use-live-run';
import { useRunChanges } from './run/use-run-changes';
import { useRunView, type RunView } from './run/use-run-view';

const { t } = runMessages;
const { t: tp } = pageMessages;

const PAGE_WIDTH = 'w-full px-4 sm:px-6';
const READING_WIDTH = 'mx-auto w-full max-w-4xl px-4 sm:px-6';
const SCROLL_AREA = 'min-h-0 flex-1 overflow-x-hidden overflow-y-auto';

export function RunPage() {
  const { runId } = useParams({ strict: false }) as { runId: string };
  return <RunPageOf key={runId} runId={runId} />;
}

function RunPageOf({ runId }: { runId: Id }) {
  const navigate = useNavigate();
  const { user, hasRole } = useSession();
  const query = useRun(runId);
  const seen = useMarkSeen();
  const live = useLiveRun(runId, query);
  const data = query.data;
  const terminal = live.transcript.status && isRunTerminal(live.transcript.status) ? live.transcript.status : null;
  const status = terminal ?? data?.run.status ?? 'queued';
  const active = isRunActive(status);

  const agent = data?.agent;
  const agentId = agent?.id;
  useEffect(() => {
    if (agentId && !active && agent?.status === 'done') seen.mutate(agentId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, active]);
  useBreadcrumbTail(...(data ? [...(agent ? [{ label: agent.name, to: '/agents/$agentId', params: { agentId: agent.id } }] : []), runTitle(data.run, 60)] : [null]));

  if (query.isLoading)
    return (
      <div className="grid h-full place-items-center">
        <Spinner className="size-6" />
      </div>
    );
  if (query.error || !data) return <EmptyState className="h-full" title={t('page.notFound')} description={optionalErrorMessage(query.error)} />;

  const { run } = data;
  const canCancel = active && (run.actingUserId === user.id || run.executorUserId === user.id || hasRole('admin'));
  const onBack = () => (agent ? void navigate({ to: '/agents/$agentId', params: { agentId: agent.id } }) : void navigate({ to: '/agents' }));
  const stop = canCancel ? <StopButton runId={run.id} /> : null;
  if (run.privateView) return <PrivateRun run={run} agent={agent ?? null} status={status} active={active} onBack={onBack} stop={stop} />;
  return <OpenRun data={data} status={status} live={live} onBack={onBack} stop={stop} />;
}

type RunData = NonNullable<ReturnType<typeof useRun>['data']>;

interface OpenRunProps {
  data: RunData;
  status: AgentRunDetails['status'];
  live: ReturnType<typeof useLiveRun>;
  onBack: () => void;
  stop: ReactNode;
}

function OpenRun({ data, status, live, onBack, stop }: OpenRunProps) {
  const { run, agent } = data;
  const { activity, rows, transcript } = live;
  const active = isRunActive(status);
  const review = useRunPageReview(run.id);
  const changes = useRunChanges(run.id, status, review, data.worktree === true);
  const { view: chosen, changeView, openRawLog } = useRunView(run.id);
  const view: RunView = changes.exist ? chosen : 'work';
  const [detailsOpen, setDetailsOpen] = useState(openRawLog);
  const { scroller, onScroll, letGo } = useStickToBottom(transcript, view === 'work');
  const field = useRef<HTMLTextAreaElement>(null);
  const canHandOff = useCanHandOff(run, status);
  const pending = useMemo(() => new Map(data.approvals.map((a) => [a.id, a])), [data.approvals]);
  const usage = transcript.usage ?? run.usage;

  const show = (place: RunView, anchor: string) => {
    if (place === 'work') letGo();
    changeView(place);
    scrollToWhenShown(anchor);
  };
  const toggleDetails = () => {
    letGo();
    setDetailsOpen(!detailsOpen);
  };

  return (
    <div className="flex h-full flex-col">
      <RunHeader
        className={PAGE_WIDTH}
        onBack={onBack}
        title={runTitle(run)}
        facts={
          <>
            <RunStatusBadge status={status} queued={run.runnerWaitReason === 'busy'} />
            <RunPayer run={run} />
          </>
        }
        actions={
          <>
            {stop}
            <RunMenu run={run} canHandOff={canHandOff} />
          </>
        }
        meta={
          <>
            {agent && <AgentAvatar agent={agent} size="sm" withStatus live runId={active ? run.id : null} />}
            <p className="min-w-0">
              {agent ? (
                <Link to="/agents/$agentId" params={{ agentId: agent.id }} className="text-ink hover:underline">
                  {agent.name}
                </Link>
              ) : (
                t('agent')
              )}
              <span className="tabular-nums">
                {' · '}
                {relativeTime(run.startedAt)} · {duration(run.startedAt, run.finishedAt)}
                {usage ? ` · ${formatUsage(usage)}` : ''}
              </span>
            </p>
          </>
        }
      />
      <NextStep
        run={run}
        status={status}
        active={active}
        approvals={data.approvals}
        review={review}
        view={view}
        onOpenChanges={() => changeView('changes')}
        onShowWork={(anchor) => show('work', anchor)}
        className={PAGE_WIDTH}
      />
      {changes.exist && (
        <div className={cn(PAGE_WIDTH, 'shrink-0 pt-2')}>
          <Tabs<RunView>
            variant="underline"
            items={[
              { id: 'work', label: tp('tab.work') },
              { id: 'changes', label: tp('tab.changes'), ...(changes.count ? { badge: <span className="text-xs text-muted tabular-nums">{changes.count}</span> } : {}) },
            ]}
            value={view}
            onChange={changeView}
          />
        </div>
      )}
      <div ref={scroller} onScroll={onScroll} className={cn(SCROLL_AREA, view !== 'work' && 'hidden')} data-testid="run-work">
        <div className={cn(READING_WIDTH, 'space-y-3 py-4')}>
          <RunWork run={run} status={status} approvals={data.approvals} rows={rows} loading={activity.isLoading} items={transcript.items} pending={pending}>
            <RunDetails
              run={run}
              status={status}
              restrictions={data.restrictions ?? []}
              noRepository={data.noRepository}
              items={transcript.items}
              pending={pending}
              open={detailsOpen}
              onToggle={toggleDetails}
              openRawLog={openRawLog}
            />
          </RunWork>
        </div>
      </div>
      {view === 'changes' && (
        <div className={SCROLL_AREA} data-testid="run-changes">
          <div className={cn(PAGE_WIDTH, 'py-4')}>
            {changes.source === 'review' && review ? <ResultReviewPanel review={review} onRevise={() => field.current?.focus()} /> : <WorktreePanel run={{ id: run.id, status }} />}
          </div>
        </div>
      )}
      <RunMessage run={run} status={status} review={review} fieldRef={field} onShowComment={(id) => show('changes', commentDomId(id))} className={READING_WIDTH} />
    </div>
  );
}
