import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from '@tanstack/react-router';
import { AlertTriangle, ArrowLeft, Brain, CheckCircle2, ChevronDown, CircleSlash, Hand, Lock, Server, ShieldAlert, ShieldCheck, Sparkles, Square, Wrench } from 'lucide-react';
import { payerBlockReason, type AgentActivityRow, type AgentDetails, type AgentRunDetails, type AgentRunEvent, type RunStatus } from '@hive/contracts';
import { DeviceWaitNotice, HandoffButton, useServerAgents, useSession, useWsEvent, useWsTopic } from '@/shell';
import { Avatar, Badge, Button, cn, Collapse, EmptyState, Markdown, Spinner, Tabs, toast } from '@/ui';
import { mergeActivity } from './activity';
import { ActivityView } from './ActivityView';
import { agentKeys, useCancelRun, useMarkSeen, useRun, useRunActivity, useRunnerAction, useRunnerDevices } from './api';
import { RunUsageSummary } from './UsagePanel';
import { useQueryClient } from '@tanstack/react-query';
import { ApprovalCard } from './ApprovalCard';
import { AutonomyButton } from './autonomy';
import { RunLimitPause } from './limit-guard';
import { RunPlans } from './plan-first';
import { RunToolRefusals } from './tool-refusals';
import { DecidesAloneChip, RunDecisions } from './agent-decisions';
import { AgentAvatar, RunStatusBadge } from './components';
import { duration, formatUsage, PAYER_RULE_LABEL, preview, pretty, relativeTime, RUN_TRIGGER_LABEL, runTitle } from './format';
import { RunNetworkNote } from './network';
import { RunSandboxNote, RunWhereBadge, sandboxNotices, SteerBox } from './RunWhere';
import { buildTranscript, mergeEvents, splitToolName, type TranscriptItem } from './transcript';
import type { AgentApproval } from './types';
import { ResultReviewPanel, RunReviewSummary, useRunPageReview } from './review/ReviewCards';
import { WorktreePanel } from './review/WorktreePanel';
import { RunCodeReview } from './review/CodeReview';
import { runMessages } from './run.messages';
import { ContinuationNote, RunContinueBox } from './continue-run';
import { RunShareButton } from './run-share';

const { t, rich } = runMessages;

function ToolCall({ item }: { item: Extract<TranscriptItem, { kind: 'tool' }> }) {
  const [open, setOpen] = useState(false);
  const { name, server } = splitToolName(item.name);
  return (
    <div className="card-quiet text-sm">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 px-3 py-2 text-left" aria-expanded={open}>
        {item.done ? item.isError ? <AlertTriangle className="size-4 shrink-0 text-danger" /> : <Wrench className="size-4 shrink-0 text-muted" /> : <Spinner className="size-4 shrink-0" />}
        <span className="font-mono text-[13px] font-medium">{name}</span>
        {server && <Badge>{server}</Badge>}
        {item.done && item.isError && <Badge tone="danger">{t('error')}</Badge>}
        <span className="min-w-0 flex-1 truncate text-xs text-muted">{preview(item.input, 100)}</span>
        <ChevronDown className={cn('size-4 shrink-0 text-subtle transition-transform', open && 'rotate-180')} />
      </button>
      <Collapse open={open}>
        <div className="space-y-2 border-t border-border-faint px-3 py-2">
          <div>
            <p className="mb-1 text-xs font-medium text-muted">{t('input')}</p>
            <pre className="max-h-64 overflow-auto rounded-lg bg-fill p-2 font-mono text-xs scrollbar-thin">{pretty(item.input)}</pre>
          </div>
          {item.done && (
            <div>
              <p className="mb-1 text-xs font-medium text-muted">{item.isError ? t('error') : t('result')}</p>
              <pre className="max-h-80 overflow-auto rounded-lg bg-fill p-2 font-mono text-xs whitespace-pre-wrap scrollbar-thin">{pretty(item.output) || '–'}</pre>
            </div>
          )}
        </div>
      </Collapse>
    </div>
  );
}

function Thinking({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-start gap-2 text-left text-sm text-muted">
      <Brain className="mt-0.5 size-4 shrink-0" />
      <span className={cn('min-w-0 flex-1 whitespace-pre-wrap', !open && 'line-clamp-2')}>{text}</span>
    </button>
  );
}

function Item({ item, pending, approvalsOnTop = false }: { item: TranscriptItem; pending: Map<string, AgentApproval>; approvalsOnTop?: boolean }) {
  switch (item.kind) {
    case 'text':
      return (
        <div className="card-quiet px-4 py-3">
          <Markdown>{item.text}</Markdown>
          {item.streaming && <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-sm bg-accent align-middle" aria-hidden />}
        </div>
      );
    case 'thinking':
      return <Thinking text={item.text} />;
    case 'tool':
      return <ToolCall item={item} />;
    case 'approval': {
      const approval = pending.get(item.requestId);
      if (approval && approvalsOnTop) {
        return (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Hand className="size-4 text-waiting-ink" /> {rich('page.approvalWaiting', { title: <span className="font-medium text-fg">{item.title}</span> })}
          </p>
        );
      }
      if (approval) return <ApprovalCard approval={approval} />;
      return (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Hand className="size-4" /> {rich('page.approvalDecided', { title: <span className="font-medium text-fg">{item.title}</span> })}
        </p>
      );
    }
    case 'auto_allowed':
      if (item.via === 'autonomy')
        return (
          <p className="flex min-w-0 items-start gap-2 px-1 text-sm text-muted">
            <Sparkles className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {rich('page.autoDecided', { title: <span className="font-medium text-fg">{item.title}</span>, rule: item.rule })}
              {item.source ? ` (${item.source})` : ''}
            </span>
          </p>
        );
      return (
        <p className="flex min-w-0 items-start gap-2 px-1 text-sm text-muted">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {rich('page.allowedByRule', { title: <span className="font-medium text-fg">{item.title}</span>, rule: <span className="font-mono text-[13px]">{item.rule}</span> })}
          </span>
        </p>
      );
    case 'steer':
      return (
        <div className="ml-auto max-w-[85%] rounded-xl bg-fill px-4 py-2 text-sm">
          <p className="text-xs font-medium text-muted">{item.author ? t('page.steerBy', { author: item.author }) : t('page.steer')}</p>
          <p className="whitespace-pre-wrap">{item.text}</p>
        </div>
      );
    case 'error':
      return (
        // D15: an error is a chip and text, not a red band
        <p className="flex items-start gap-2 text-sm text-fg">
          <Badge tone="danger" className="mt-px shrink-0">
            {t('error')}
          </Badge>
          <span className="min-w-0 break-words">{item.message}</span>
        </p>
      );
    case 'done':
      return (
        <p className="flex items-center justify-center gap-2 py-2 text-xs text-muted">
          {item.status === 'succeeded' ? <CheckCircle2 className="size-4 text-success" /> : <CircleSlash className="size-4" />}
          {item.status === 'succeeded' ? t('page.done') : item.status === 'cancelled' ? t('page.cancelled') : t('page.failed')}
        </p>
      );
  }
}

/**
 * PLQ-429: "Result review" is a third view when the run produced a result version; PLQ-431:
 * "File changes" (the live worktree) when the run works in a git worktree on the server.
 */
type RunView = 'activity' | 'raw' | 'review' | 'changes';
const REVIEW_HASH = '#przeglad';
const CHANGES_HASH = '#zmiany';
const VIEW_KEY = 'hive.agents.runView';

function viewOfHash(hash: string): RunView | null {
  const h = hash.startsWith('#') ? hash : `#${hash}`;
  return h === REVIEW_HASH ? 'review' : h === CHANGES_HASH ? 'changes' : null;
}

function initialView(): RunView {
  const fromHash = typeof window !== 'undefined' ? viewOfHash(window.location.hash) : null;
  if (fromHash) return fromHash;
  try {
    return localStorage.getItem(VIEW_KEY) === 'raw' ? 'raw' : 'activity';
  } catch {
    return 'activity';
  }
}

export function RunPage() {
  const { runId } = useParams({ strict: false }) as { runId: string };
  const navigate = useNavigate();
  const { user, hasRole } = useSession();
  const query = useRun(runId);
  const cancel = useCancelRun();
  const seen = useMarkSeen();
  const [live, setLive] = useState<AgentRunEvent[]>([]);
  const liveRef = useRef(live);
  liveRef.current = live;
  const markRef = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const qc = useQueryClient();
  // PLQ-607: the steps and the result review of a run only for its participants (a private view has none to fetch)
  const participant = query.data !== undefined && !query.data.run.privateView;
  const activity = useRunActivity(runId, participant);
  const review = useRunPageReview(runId, participant);
  const [liveRows, setLiveRows] = useState<ReadonlyMap<string, AgentActivityRow>>(new Map());
  const [view, setView] = useState<RunView>(initialView);
  // a link to #przeglad / #zmiany of the run already on screen switches the view
  const hash = useLocation({ select: (l) => l.hash });
  useEffect(() => {
    const v = viewOfHash(hash);
    if (v) setView(v);
  }, [hash, runId]);
  const changeView = (v: RunView) => {
    setView(v);
    try {
      if (v === 'activity' || v === 'raw') localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* per-viewer convenience only */
    }
  };

  useWsTopic(`agent.run:${runId}`);
  useWsEvent('agent.run.event', (p) => {
    if (p.runId !== runId) return;
    setLive((l) => [...l, p.event]);
    if (p.event.type === 'done' || p.event.type === 'approval_request' || p.event.type === 'status') void query.refetch();
    if (p.event.type === 'done') void qc.invalidateQueries({ queryKey: agentKeys.runUsage(runId) });
  });
  // PLAN §15.1 p.13: rows are created and then updated in place by id
  useWsEvent('agent.activity.row', (p) => {
    if (p.runId !== runId) return;
    setLiveRows((m) => new Map(m).set(p.row.id, p.row));
  });
  useWsEvent('agent.usage.recorded', (p) => {
    if (p.usage.runId === runId) void qc.invalidateQueries({ queryKey: agentKeys.runUsage(runId) });
  });
  const rows = useMemo(() => mergeActivity(activity.data ?? [], liveRows), [activity.data, liveRows]);
  useWsEvent('agent.approval.decided', (p) => {
    if (p.approval.runId === runId) void query.refetch();
  });

  // drop live events that the refetched transcript now contains
  useEffect(() => {
    if (query.isFetching) markRef.current = liveRef.current.length;
  }, [query.isFetching]);
  useEffect(() => {
    setLive((l) => l.slice(markRef.current));
    markRef.current = 0;
  }, [query.dataUpdatedAt]);

  const data = query.data;
  const events = useMemo(
    () =>
      mergeEvents(
        (data?.events ?? []).map((e) => e.data),
        live,
      ),
    [data?.events, live],
  );
  const transcript = useMemo(() => buildTranscript(events), [events]);
  const pending = useMemo(() => new Map((data?.approvals ?? []).map((a) => [a.id, a])), [data?.approvals]);
  const status = transcript.status && ['succeeded', 'failed', 'cancelled'].includes(transcript.status) ? transcript.status : (data?.run.status ?? 'queued');
  const active = status === 'queued' || status === 'running' || status === 'blocked' || status === 'waiting_for_runner';

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [transcript.items.length, events.length]);

  const agentId = data?.agent?.id;
  useEffect(() => {
    if (agentId && !active && data?.agent?.status === 'done') seen.mutate(agentId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, active]);

  if (query.isLoading)
    return (
      <div className="grid h-full place-items-center">
        <Spinner className="size-6" />
      </div>
    );
  if (query.error || !data) return <EmptyState className="h-full" title={t('page.notFound')} description={(query.error as Error | null)?.message} />;

  const { run, agent } = data;
  // the executor of a handed-off run may stop work on their account too (PLAN §5a)
  const canCancel = active && (run.actingUserId === user.id || run.executorUserId === user.id || hasRole('admin'));
  if (run.privateView)
    return (
      <PrivateRun
        run={run}
        agent={agent}
        status={status}
        active={active}
        onBack={() => (agent ? void navigate({ to: '/agents/$agentId', params: { agentId: agent.id } }) : void navigate({ to: '/agents' }))}
        stop={
          canCancel ? (
            <Button
              variant="outline"
              size="sm"
              icon={<Square className="size-3.5" />}
              loading={cancel.isPending}
              onClick={() => cancel.mutate(run.id, { onError: (err) => toast.error(t('page.cancelFailed'), { description: (err as Error).message }) })}
            >
              {t('page.stop')}
            </Button>
          ) : null
        }
      />
    );
  const restrictions = data.restrictions ?? [];
  const lastTextKey = transcript.items.findLast((i) => i.kind === 'text')?.key ?? null;
  const usage = transcript.usage ?? run.usage;
  const showReview = view === 'review' && review !== null;
  const showChanges = view === 'changes' && data.worktree === true;
  const wideView = showReview || showChanges;

  // the header, the notices under it and the column share one width and left edge (docs/DESIGN.md "Page header")
  const column = cn('mx-auto w-full px-4 sm:px-6', wideView ? 'max-w-6xl' : 'max-w-3xl');

  return (
    <div className="flex h-full flex-col">
      <RunHeader
        className={column}
        onBack={() => (agent ? void navigate({ to: '/agents/$agentId', params: { agentId: agent.id } }) : void navigate({ to: '/agents' }))}
        avatar={agent && <AgentAvatar agent={agent} size="md" withStatus live runId={active ? run.id : null} />}
        title={agent?.name ?? t('agent')}
        meta={
          <>
            {relativeTime(run.startedAt)} · {duration(run.startedAt, run.finishedAt)}
            {usage ? ` · ${formatUsage(usage)}` : ''}
          </>
        }
        actions={
          <>
            {/* PLQ-430: the run's autonomy level and where it comes from; its person (or an admin) changes it for this run */}
            {(run.actingUserId === user.id || hasRole('admin')) && <AutonomyButton place={{ runId: run.id }} title={t('page.autonomy')} />}
            {/* PLQ-615 (D66 a2): share the run with a person or a channel */}
            <RunShareButton run={run} />
            {/* PLAN §5a: work that did not run (e.g. exhausted limits) can go to someone with free limits */}
            {!active && run.actingUserId === user.id && !run.executorUserId && (status === 'failed' || status === 'cancelled') && (
              <HandoffButton
                target={{ kind: 'run', id: run.id, title: runTitle(run, 80) }}
                agentId={run.agentId}
                variant={new URLSearchParams(window.location.search).has('handoff') ? 'primary' : 'ghost'}
              />
            )}
            {canCancel && (
              <Button
                variant="outline"
                size="sm"
                icon={<Square className="size-3.5" />}
                loading={cancel.isPending}
                onClick={() => cancel.mutate(run.id, { onError: (err) => toast.error(t('page.cancelFailed'), { description: (err as Error).message }) })}
              >
                {t('page.stop')}
              </Button>
            )}
          </>
        }
      >
        <RunStatusBadge status={status} />
        {/* PLQ-561 (D57): "Decide and report": the agent picks its recommended option and reports it */}
        <DecidesAloneChip runId={run.id} />
        {/* where it runs, who started it and who pays */}
        <RunWhereBadge run={run} />
        {run.provenance && <span className="truncate">{t('page.startedBy', { who: RUN_TRIGGER_LABEL[run.provenance.kind] })}</span>}
        {run.payer && (
          <span className="truncate" title={t('page.whoPays', { rule: PAYER_RULE_LABEL[run.payer.rule] })}>
            {t('page.onLimit', { who: run.payer.userId === user.id ? t('page.yours') : (run.payer.name ?? t('page.someoneElse')) })}
            {run.payer.rule === 'handoff' ? t('page.handoff') : run.payer.rule === 'automation_owner' ? t('page.automationOwner') : run.payer.rule === 'workflow' ? t('page.workflow') : ''}
          </span>
        )}
        {!run.payer && run.executorUserId && <span className="truncate">{t('page.handedOff', { who: run.executorUserId === user.id ? t('page.handedOffYou') : t('page.handedOffOther') })}</span>}
        <ContinuationNote run={run} />
      </RunHeader>

      {status === 'waiting_for_runner' && (
        <WaitingForRunner
          className={column}
          runId={run.id}
          runner={run.runner}
          waitUntil={run.runnerWaitUntil ?? null}
          canAct={run.actingUserId === user.id || hasRole('admin')}
          canHandOff={run.actingUserId === user.id && !run.executorUserId}
          handoffTitle={runTitle(run, 80)}
          agentId={run.agentId}
        />
      )}
      {/* PLQ-577 (D60, a1): no device of the payer could run it; the payer without any device sees how to add one */}
      {status === 'failed' && run.actingUserId === user.id && payerBlockReason(run.error) === 'no_runner' && (
        <div className={cn(column, 'pb-3')}>
          <DeviceWaitNotice state="blocked" noDevice data-testid="run-no-device">
            {t('runner.blocked')}
          </DeviceWaitNotice>
        </div>
      )}
      {/* F7: the run stopped at 95 % of its payer's limit and waits for a decision */}
      {status === 'blocked' && data.approvals.length === 0 && <RunLimitPause runId={run.id} blocked className={cn(column, 'pb-3')} />}
      {/* D15 / D70: the waiting decisions as quiet cards with their "Waiting for you" chip, no amber band */}
      {status === 'blocked' && data.approvals.length > 0 && (
        <div role="alert" className={cn(column, 'space-y-2 pb-3')}>
          <p className="flex items-center gap-2 text-sm font-medium">
            <Hand className="size-4 text-waiting-ink" />
            {run.actingUserId === user.id ? t('page.waitingForYou') : t('page.waitingForStarter')}
          </p>
          {data.approvals.map((a) => (
            <ApprovalCard key={a.id} approval={a} compact />
          ))}
        </div>
      )}

      <div
        ref={scroller}
        className="flex-1 overflow-y-auto"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        <div className={cn(column, 'space-y-3 pt-1 pb-4 sm:pb-6')}>
          {restrictions.length > 0 && (
            <p className="card-quiet flex items-start gap-2 px-3 py-2 text-xs text-muted">
              <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>{t('page.restricted', { restrictions: restrictions.join('; ') })}</span>
            </p>
          )}
          <RunNetworkNote network={run.network} unattended={run.context['runnerStart'] === 'unattended'} />
          <RunSandboxNote run={run} notices={sandboxNotices(transcript.items.flatMap((i) => (i.kind === 'thinking' ? [i.text] : [])))} />
          <RunUsageSummary runId={run.id} />
          {/* PLQ-433: the plan waiting for approval, and the record of every version */}
          <RunPlans runId={run.id} planFirst={run.planPhase != null} />
          {/* PLQ-561 part 8: tool calls refused while nobody was available, with "Approve and finish" */}
          <RunToolRefusals runId={run.id} runActive={active} />
          {/* PLQ-561 (D57): the choices the agent made on its own, to keep or change */}
          {!wideView && <RunDecisions runId={run.id} />}
          {/* PLQ-542 (D52): a code review run: its models and findings, ranked */}
          {!wideView && <RunCodeReview run={{ ...run, status }} />}
          {review && !wideView && <RunReviewSummary review={review} onOpen={() => changeView('review')} />}
          <Tabs<RunView>
            variant="pill"
            items={[
              { id: 'activity', label: t('view.activity') },
              { id: 'raw', label: t('view.raw') },
              ...(review ? [{ id: 'review' as const, label: t('view.review') }] : []),
              ...(data.worktree ? [{ id: 'changes' as const, label: t('view.changes') }] : []),
            ]}
            value={(view === 'review' && !review) || (view === 'changes' && !data.worktree) ? 'activity' : view}
            onChange={changeView}
          />
          {showReview && <ResultReviewPanel review={review} />}
          {showChanges && <WorktreePanel run={{ ...run, status }} mode="unified" />}
          <div className={cn('flex items-start gap-3', wideView && 'hidden')}>
            <Avatar name={run.actingUserId === user.id ? user.name : t('user')} src={run.actingUserId === user.id ? user.avatarUrl : null} size="sm" />
            <div className="min-w-0 flex-1 rounded-xl bg-fill px-4 py-3">
              <Markdown>{run.prompt}</Markdown>
            </div>
          </div>
          <div className={cn('space-y-3 pl-0 sm:pl-10', wideView && 'hidden')}>
            {view !== 'raw' ? (
              <>
                <ActivityView rows={rows} loading={activity.isLoading} />
                {/* the answer and pending decisions stay visible in the readable view */}
                {transcript.items
                  .filter((item) => (item.kind === 'text' && (item.streaming || item.key === lastTextKey)) || (item.kind === 'approval' && pending.has(item.requestId)) || item.kind === 'done')
                  .map((item) => (
                    <Item key={item.key} item={item} pending={pending} approvalsOnTop={status === 'blocked' && data.approvals.length > 0} />
                  ))}
              </>
            ) : (
              transcript.items.map((item) => <Item key={item.key} item={item} pending={pending} approvalsOnTop={status === 'blocked' && data.approvals.length > 0} />)
            )}
            {active && !transcript.items.some((i) => i.kind === 'text' && i.streaming) && (
              <p className="flex items-center gap-2 text-sm text-muted">
                <Spinner className="size-4" />
                {status === 'blocked' ? t('page.waitingDecision') : status === 'queued' ? t('page.queued') : t('page.working')}
              </p>
            )}
            {run.error && !active && !transcript.items.some((i) => i.kind === 'error') && <Item item={{ kind: 'error', key: 'run-error', message: run.error }} pending={pending} />}
          </div>
        </div>
      </div>
      {(status === 'running' || status === 'blocked') && run.actingUserId === user.id && (run.runner.startsWith('device:') || run.runtime === 'core') && <SteerBox runId={run.id} />}
      {/* PLQ-613 (D67): after the end, "Add an instruction" where the correction field was */}
      <RunContinueBox run={run} status={status} className={column} />
    </div>
  );
}

/**
 * The run page's header, the page header pattern (docs/DESIGN.md "Page header") with the agent's
 * live avatar as its mascot moment, like the agent page: back, avatar, the agent's name with one
 * muted line, the actions on the right; under it one row of chips (status, where it runs) and meta.
 * Flat on the content plane: no band, no fill, no bottom border. `className` sets the column.
 */
function RunHeader({
  className,
  onBack,
  avatar,
  title,
  meta,
  actions,
  children,
}: {
  className: string;
  onBack: () => void;
  avatar: ReactNode;
  title: ReactNode;
  meta: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div data-page-header className="w-full shrink-0">
      <div className={cn(className, 'space-y-2 pt-4 pb-3 sm:pt-6')}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex min-w-[min(14rem,100%)] flex-1 items-center gap-3">
            <Button variant="ghost" size="icon" aria-label={t('page.back')} onClick={onBack} className="-ml-2 shrink-0">
              <ArrowLeft className="size-4" />
            </Button>
            {avatar}
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-lg sm:text-xl">{title}</h1>
              <p className="truncate text-sm text-muted">{meta}</p>
            </div>
          </div>
          {actions && <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </div>
        {children && <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted">{children}</div>}
      </div>
    </div>
  );
}

/**
 * PLQ-607 (D66 d1): the run page of someone who is not a participant of the run: who
 * worked, when, how long and the status; admins and the agent's owner also the error, usage and
 * cost. No prompt, steps, result or decisions.
 */
function PrivateRun({ run, agent, status, active, onBack, stop }: { run: AgentRunDetails; agent: AgentDetails | null; status: RunStatus; active: boolean; onBack: () => void; stop: ReactNode }) {
  const usageView = run.privateView === 'usage';
  return (
    <div className="flex h-full flex-col" data-testid="run-private">
      <RunHeader
        className="mx-auto w-full max-w-3xl px-4 sm:px-6"
        onBack={onBack}
        avatar={agent && <AgentAvatar agent={agent} size="md" withStatus />}
        title={agent?.name ?? t('agent')}
        meta={
          <>
            {relativeTime(run.startedAt)} · {duration(run.startedAt, run.finishedAt)}
            {usageView && run.usage ? ` · ${formatUsage(run.usage)}` : ''}
          </>
        }
        actions={stop}
      >
        <RunStatusBadge status={status} />
        {run.provenance && <span className="truncate">{t('page.startedBy', { who: RUN_TRIGGER_LABEL[run.provenance.kind] })}</span>}
      </RunHeader>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-3 px-4 pt-1 pb-4 sm:px-6 sm:pb-6">
          <div className="card-quiet flex items-start gap-3 p-3 text-sm">
            <span className="card-quiet-icon" aria-hidden>
              <Lock />
            </span>
            <div className="min-w-0 space-y-1">
              <p className="font-medium">{runTitle(run)}</p>
              <p className="text-muted">{usageView ? t('page.privateUsage') : t('page.privateStatus')}</p>
            </div>
          </div>
          {usageView && <RunUsageSummary runId={run.id} />}
          {usageView && run.error && !active && <Item item={{ kind: 'error', key: 'run-error', message: run.error }} pending={new Map()} />}
        </div>
      </div>
    </div>
  );
}

/**
 * PLAN §4a, D60 (PLQ-573, a1): the run waits for one of its payer's devices until `waitUntil`, then
 * it is blocked. "Hand off…" is offered right away; "Move to the server" only in the transitional
 * server mode.
 */
function WaitingForRunner({
  runId,
  runner,
  waitUntil,
  canAct,
  canHandOff,
  handoffTitle,
  agentId,
  className,
}: {
  className?: string;
  runId: string;
  runner: string;
  waitUntil: string | null;
  canAct: boolean;
  canHandOff: boolean;
  handoffTitle: string;
  agentId: string;
}) {
  const action = useRunnerAction();
  const devices = useRunnerDevices();
  const serverAgents = useServerAgents();
  const device = runner.startsWith('device:') ? devices.data?.find((d) => d.id === runner.slice('device:'.length)) : undefined;
  const run = (a: 'resume' | 'move-to-server') =>
    action.mutate(
      { runId, action: a },
      {
        onSuccess: () => toast.success(a === 'resume' ? t('runner.resumed') : t('runner.moved')),
        onError: (err) => toast.error(a === 'resume' ? t('runner.resumeFailed') : t('runner.moveFailed'), { description: (err as Error).message }),
      },
    );
  return (
    // PLQ-577 (D60, a1): the same notice as chat, workflow steps and automations, with the countdown
    <div className={cn(className, 'pb-3')}>
      <DeviceWaitNotice
        state="waiting"
        deadline={waitUntil}
        data-testid="run-waiting-for-device"
        actions={
          canAct || canHandOff ? (
            <>
              {canAct && serverAgents && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Server className="size-3.5" />}
                  loading={action.isPending && action.variables?.action === 'move-to-server'}
                  onClick={() => run('move-to-server')}
                >
                  {t('runner.moveToServer')}
                </Button>
              )}
              {canAct && (
                <Button size="sm" variant="outline" loading={action.isPending && action.variables?.action === 'resume'} onClick={() => run('resume')}>
                  {t('runner.resume')}
                </Button>
              )}
              {canHandOff && <HandoffButton size="sm" variant="primary" target={{ kind: 'run', id: runId, title: handoffTitle }} agentId={agentId} />}
            </>
          ) : null
        }
      >
        {device ? t('runner.deviceOffline', { name: device.name }) : t('runner.someDeviceOffline')} {t('runner.hint')}
      </DeviceWaitNotice>
    </div>
  );
}
