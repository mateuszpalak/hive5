import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from '@tanstack/react-router';
import { AlertTriangle, ArrowLeft, Brain, CheckCircle2, ChevronDown, CircleSlash, Hand, Laptop, Server, ShieldAlert, ShieldCheck, Sparkles, Square, Wrench } from 'lucide-react';
import { describeProvenance, RUN_PAYER_RULE_LABELS, type AgentActivityRow, type AgentRunEvent } from '@hive/contracts';
import { HandoffButton, RightPanel, useRightSidebarOpen, useSession, useWsEvent, useWsTopic } from '@/shell';
import { Avatar, Badge, Button, cn, EmptyState, Markdown, Spinner, Tabs, toast } from '@/ui';
import { mergeActivity } from './activity';
import { ActivityView } from './ActivityView';
import { agentKeys, useCancelRun, useMarkSeen, useRun, useRunActivity, useRunnerAction, useRunnerDevices } from './api';
import { RunUsageSummary } from './UsagePanel';
import { useQueryClient } from '@tanstack/react-query';
import { ApprovalCard } from './ApprovalCard';
import { AutonomyButton } from './autonomy';
import { RunLimitPause } from './limit-guard';
import { RunPlans } from './plan-first';
import { AgentAvatar, RunStatusBadge } from './components';
import { duration, formatUsage, preview, pretty, relativeTime, runTitle } from './format';
import { RunWhereBadge, SteerBox } from './RunWhere';
import { buildTranscript, mergeEvents, splitToolName, type TranscriptItem } from './transcript';
import type { AgentApproval } from './types';
import { ResultReviewPanel, RunReviewSummary, useRunPageReview } from './review/ReviewCards';
import { WorktreePanel } from './review/WorktreePanel';

function ToolCall({ item }: { item: Extract<TranscriptItem, { kind: 'tool' }> }) {
  const [open, setOpen] = useState(false);
  const { name, server } = splitToolName(item.name);
  return (
    <div className={cn('rounded-lg border text-sm', 'border-border bg-surface')}>
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 px-3 py-2 text-left" aria-expanded={open}>
        {item.done ? item.isError ? <AlertTriangle className="size-4 shrink-0 text-danger" /> : <Wrench className="size-4 shrink-0 text-muted" /> : <Spinner className="size-4 shrink-0" />}
        <span className="font-mono text-[13px] font-medium">{name}</span>
        {server && <Badge>{server}</Badge>}
        {item.done && item.isError && <Badge tone="danger">Błąd</Badge>}
        <span className="min-w-0 flex-1 truncate text-xs text-muted">{preview(item.input, 100)}</span>
        <ChevronDown className={cn('size-4 shrink-0 text-subtle transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="space-y-2 border-t border-border px-3 py-2">
          <div>
            <p className="mb-1 text-xs font-medium text-muted">Wejście</p>
            <pre className="max-h-64 overflow-auto rounded bg-surface-2 p-2 font-mono text-xs scrollbar-thin">{pretty(item.input)}</pre>
          </div>
          {item.done && (
            <div>
              <p className="mb-1 text-xs font-medium text-muted">{item.isError ? 'Błąd' : 'Wynik'}</p>
              <pre className="max-h-80 overflow-auto rounded bg-surface-2 p-2 font-mono text-xs whitespace-pre-wrap scrollbar-thin">{pretty(item.output) || '—'}</pre>
            </div>
          )}
        </div>
      )}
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
        <div className="rounded-xl bg-surface px-4 py-3 shadow-sm ring-1 ring-border">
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
          <p className="flex items-center gap-2 text-sm text-warning">
            <Hand className="size-4" /> Prośba o akceptację: <span className="font-medium text-fg">{item.title}</span> — czeka na decyzję (u góry)
          </p>
        );
      }
      if (approval) return <ApprovalCard approval={approval} />;
      return (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Hand className="size-4" /> Prośba o akceptację: <span className="font-medium text-fg">{item.title}</span> — rozstrzygnięta
        </p>
      );
    }
    case 'auto_allowed':
      if (item.via === 'autonomy')
        return (
          <p className="flex min-w-0 items-start gap-2 px-1 text-sm text-muted">
            <Sparkles className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <span className="font-medium text-fg">{item.title}</span> — rozstrzygnięte automatycznie: {item.rule}
              {item.source ? ` (${item.source})` : ''}
            </span>
          </p>
        );
      return (
        <p className="flex min-w-0 items-start gap-2 px-1 text-sm text-muted">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <span className="font-medium text-fg">{item.title}</span> — dozwolone regułą <span className="font-mono text-[13px]">{item.rule}</span>
          </span>
        </p>
      );
    case 'steer':
      return (
        <div className="ml-auto max-w-[85%] rounded-xl bg-accent-soft px-4 py-2 text-sm">
          <p className="text-xs font-medium text-muted">{item.author ? `${item.author} — korekta w trakcie` : 'Korekta w trakcie'}</p>
          <p className="whitespace-pre-wrap">{item.text}</p>
        </div>
      );
    case 'error':
      return (
        <div className="flex items-start gap-2 rounded-lg border border-danger/40 bg-danger-soft/40 px-3 py-2 text-sm text-danger">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 break-words">{item.message}</span>
        </div>
      );
    case 'done':
      return (
        <p className="flex items-center justify-center gap-2 py-2 text-xs text-muted">
          {item.status === 'succeeded' ? <CheckCircle2 className="size-4 text-success" /> : <CircleSlash className="size-4" />}
          {item.status === 'succeeded' ? 'Agent zakończył pracę' : item.status === 'cancelled' ? 'Przebieg anulowany' : 'Przebieg zakończony błędem'}
        </p>
      );
  }
}

/**
 * PLQ-429: „Przegląd wyniku” is a third view when the run produced a result version; PLQ-431:
 * „Zmiany w plikach” (the live worktree) when the run works in a git worktree on the server.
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
  const inSidebar = useRightSidebarOpen();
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
  const activity = useRunActivity(runId);
  const review = useRunPageReview(runId);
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
  if (query.error || !data) return <EmptyState className="h-full" title="Nie znaleziono przebiegu" description={(query.error as Error | null)?.message} />;

  const { run, agent } = data;
  // the executor of a handed-off run may stop work on their account too (PLAN §5a)
  const canCancel = active && (run.actingUserId === user.id || run.executorUserId === user.id || hasRole('admin'));
  const restrictions = data.restrictions ?? [];
  const lastTextKey = transcript.items.findLast((i) => i.kind === 'text')?.key ?? null;
  const usage = transcript.usage ?? run.usage;
  const showReview = view === 'review' && review !== null;
  const showChanges = view === 'changes' && data.worktree === true;
  const wideView = showReview || showChanges;

  const runDetails = (
    <>
      <RunWhereBadge run={run} />
      {run.provenance && <p className="truncate text-xs text-muted">Uruchomione przez: {describeProvenance(run.provenance)}</p>}
      {run.payer && (
        <p className="truncate text-xs text-muted" title={`Kto płaci: ${RUN_PAYER_RULE_LABELS[run.payer.rule]}`}>
          Na limicie: {run.payer.userId === user.id ? 'Twoim' : (run.payer.name ?? 'innej osoby z zespołu')}
          {run.payer.rule === 'handoff' ? ' (zlecone wykonanie)' : run.payer.rule === 'automation_owner' ? ' (właściciel automatyzacji)' : run.payer.rule === 'workflow' ? ' (workflow)' : ''}
        </p>
      )}
      {!run.payer && run.executorUserId && <p className="truncate text-xs text-muted">Zlecone: wykonuje {run.executorUserId === user.id ? 'Ty (na Twoim koncie)' : 'inna osoba z zespołu'}</p>}
    </>
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-border bg-surface px-3 py-2.5 sm:px-6">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Wróć do agenta"
          onClick={() => (agent ? void navigate({ to: '/agents/$agentId', params: { agentId: agent.id } }) : void navigate({ to: '/agents' }))}
        >
          <ArrowLeft className="size-4" />
        </Button>
        {agent && <AgentAvatar agent={agent} size="md" withStatus live runId={active ? run.id : null} />}
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{agent?.name ?? 'Agent'}</p>
          <p className="truncate text-xs text-muted">
            {relativeTime(run.startedAt)} · {duration(run.startedAt, run.finishedAt)}
            {usage ? ` · ${formatUsage(usage)}` : ''}
          </p>
          {/* where it runs, who started it and who pays: in the right sidebar while it's open (PLQ-444) */}
          {inSidebar ? (
            <RightPanel title="Szczegóły przebiegu">
              <div className="space-y-1.5 [&_p]:whitespace-normal">{runDetails}</div>
            </RightPanel>
          ) : (
            runDetails
          )}
        </div>
        {/* PLQ-430: the run's autonomy level and where it comes from; its person (or an admin) changes it for this run */}
        {(run.actingUserId === user.id || hasRole('admin')) && <AutonomyButton place={{ runId: run.id }} title="Poziom autonomii tego przebiegu" />}
        <RunStatusBadge status={status} />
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
            onClick={() => cancel.mutate(run.id, { onError: (err) => toast.error('Nie udało się anulować', { description: (err as Error).message }) })}
          >
            Zatrzymaj
          </Button>
        )}
      </div>

      {status === 'waiting_for_runner' && <WaitingForRunner runId={run.id} runner={run.runner} canAct={run.actingUserId === user.id || hasRole('admin')} />}
      {/* F7: the run stopped at 95 % of its payer's limit and waits for a decision */}
      {status === 'blocked' && data.approvals.length === 0 && <RunLimitPause runId={run.id} blocked className="border-b border-border px-3 py-3 sm:px-6" />}
      {status === 'blocked' && data.approvals.length > 0 && (
        <div role="alert" className="space-y-2 border-b border-status-blocked/40 bg-waiting-soft/40 px-3 py-3 sm:px-6">
          <p className="flex items-center gap-2 text-sm font-medium">
            <Hand className="size-4 text-waiting-ink" />
            {run.actingUserId === user.id ? 'Agent czeka na Twoją decyzję' : 'Agent czeka na decyzję osoby, która go uruchomiła'}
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
        <div className={cn('mx-auto w-full space-y-3 p-4 sm:p-6', wideView ? 'max-w-6xl' : 'max-w-3xl')}>
          {restrictions.length > 0 && (
            <p className="flex items-start gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs text-muted">
              <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>Przebieg bez uprawnień właściciela agenta: {restrictions.join('; ')}.</span>
            </p>
          )}
          <RunUsageSummary runId={run.id} />
          {/* PLQ-433: the plan waiting for approval, and the record of every version */}
          <RunPlans runId={run.id} planFirst={run.planPhase != null} />
          {review && !wideView && <RunReviewSummary review={review} onOpen={() => changeView('review')} />}
          <Tabs<RunView>
            variant="pill"
            items={[
              { id: 'activity', label: 'Przebieg pracy' },
              { id: 'raw', label: 'Surowy log' },
              ...(review ? [{ id: 'review' as const, label: 'Przegląd wyniku' }] : []),
              ...(data.worktree ? [{ id: 'changes' as const, label: 'Zmiany w plikach' }] : []),
            ]}
            value={(view === 'review' && !review) || (view === 'changes' && !data.worktree) ? 'activity' : view}
            onChange={changeView}
          />
          {showReview && <ResultReviewPanel review={review} />}
          {showChanges && <WorktreePanel run={{ ...run, status }} mode="unified" />}
          <div className={cn('flex items-start gap-3', wideView && 'hidden')}>
            <Avatar name={run.actingUserId === user.id ? user.name : 'Użytkownik'} src={run.actingUserId === user.id ? user.avatarUrl : null} size="sm" />
            <div className="min-w-0 flex-1 rounded-xl bg-accent-soft/40 px-4 py-3">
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
                {status === 'blocked' ? 'Czeka na Twoją decyzję…' : status === 'queued' ? 'W kolejce…' : 'Pracuje…'}
              </p>
            )}
            {run.error && !active && !transcript.items.some((i) => i.kind === 'error') && <Item item={{ kind: 'error', key: 'run-error', message: run.error }} pending={pending} />}
          </div>
        </div>
      </div>
      {(status === 'running' || status === 'blocked') && run.actingUserId === user.id && (run.runner.startsWith('device:') || run.runtime === 'core') && <SteerBox runId={run.id} />}
    </div>
  );
}

/** PLAN §4a: the run targets a device that is offline. */
function WaitingForRunner({ runId, runner, canAct }: { runId: string; runner: string; canAct: boolean }) {
  const action = useRunnerAction();
  const devices = useRunnerDevices();
  const device = runner.startsWith('device:') ? devices.data?.find((d) => d.id === runner.slice('device:'.length)) : undefined;
  const run = (a: 'resume' | 'move-to-server') =>
    action.mutate(
      { runId, action: a },
      {
        onSuccess: () => toast.success(a === 'resume' ? 'Wysłano na urządzenie' : 'Przeniesiono na serwer'),
        onError: (err) => toast.error(a === 'resume' ? 'Nie udało się wznowić' : 'Nie udało się przenieść', { description: (err as Error).message }),
      },
    );
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 border-b border-border bg-surface-2 px-3 py-2.5 text-sm sm:px-6">
      <Laptop className="size-4 shrink-0 text-muted" />
      <p className="min-w-0 flex-1">
        {device ? `Urządzenie „${device.name}” jest offline.` : 'Urządzenie, na którym ma działać agent, jest offline.'} Przebieg wystartuje automatycznie, gdy aplikacja Hive5 na nim się połączy
        (Ustawienia → Urządzenia → „Udostępniaj to urządzenie”) — albo przenieś go na serwer.
      </p>
      {canAct && (
        <div className="flex gap-2">
          <Button size="sm" variant="outline" loading={action.isPending && action.variables?.action === 'resume'} onClick={() => run('resume')}>
            Wznów
          </Button>
          <Button size="sm" variant="primary" icon={<Server className="size-3.5" />} loading={action.isPending && action.variables?.action === 'move-to-server'} onClick={() => run('move-to-server')}>
            Przenieś na serwer
          </Button>
        </div>
      )}
    </div>
  );
}
