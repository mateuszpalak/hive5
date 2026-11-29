import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  Brain,
  Check,
  ChevronRight,
  CircleSlash,
  Code2,
  FileText,
  FlaskConical,
  Globe,
  Hand,
  ListChecks,
  NotebookPen,
  Search,
  SquareTerminal,
  Users,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import {
  AGENT_ACTIVITY_VERB_LABELS,
  activityVerbLabel,
  BACKGROUND_RUN_MS,
  summarizeActivity,
  type AgentActivityRow,
  type AgentActivityVerb,
  type AgentRunWorkSummary,
  type AgentWorkTool,
  type RunStatus,
} from '@hive/contracts';
import { useWsEvent, useWsTopic, type AgentReplySlotProps } from '@/shell';
import { cn, Spinner } from '@/ui';
import { foldActivity, mergeActivity, type ActivityItem } from './activity';
import { ICONS } from './ActivityView';
import { agentKeys, useRun, useRunActivity, useWorkSummary } from './api';
import { clockTime, countOf, pretty, shortDuration, spanMs } from './format';
import { buildTranscript } from './transcript';

/**
 * Idea W1 — under an agent's reply in chat: the run behind it in one collapsed line
 * („5 kroków · Pliki, Terminal · 12 s”), live while the agent works. The disclosure opens the
 * steps (the activity rows of the run page) with times and the tool inputs / outputs, and links
 * to the full run. Visibility is the server's: a run the viewer may not read has no summary and
 * the block is not shown.
 */

const ACTIVE: readonly RunStatus[] = ['queued', 'running', 'blocked', 'waiting_for_runner'];
/** steps listed inline; the rest is on the run page */
const MAX_ITEMS = 40;
const CLIP = 600;

/** what the agent is doing right now (the run page's labels are in the past tense) */
const NOW: Record<AgentActivityVerb, string> = {
  read: 'Czyta',
  searched: 'Szuka',
  edited: 'Edytuje',
  created: 'Tworzy',
  deleted: 'Usuwa',
  ran: 'Uruchamia',
  tested: 'Uruchamia testy',
  fetched: 'Pobiera',
  called: 'Używa narzędzia',
  delegated: 'Zleca',
  asked: 'Czeka na zgodę',
  allowed: 'Dozwolone regułą',
  replied: 'Odpowiada',
  thought: 'Myśli',
  guarded: 'Bezpiecznik',
  failed: 'Błąd',
};

const TOOL_ICONS: Record<string, LucideIcon> = {
  files: FileText,
  search: Search,
  terminal: SquareTerminal,
  tests: FlaskConical,
  web: Globe,
  subagent: Users,
  knowledge: BookOpen,
  tasks: ListChecks,
  memory: Brain,
  canvas: NotebookPen,
  code: Code2,
};

const stepCount = (n: number) => countOf(n, 'krok', 'kroki', 'kroków');
const rowIcon = (row: AgentActivityRow): LucideIcon => (row.object === 'lista zadań' ? ListChecks : (ICONS[row.verb] ?? Wrench));

/** one-second clock while the run is live (durations tick) */
function useNow(live: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [live]);
  return now;
}

export function AgentWorkBlock({ runId, streaming }: AgentReplySlotProps) {
  if (!runId) return null;
  return <WorkBlock key={runId} runId={runId} streaming={streaming} />;
}

function WorkBlock({ runId, streaming }: { runId: string; streaming: boolean }) {
  const qc = useQueryClient();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const summaryQ = useWorkSummary(runId);
  const base = summaryQ.data ?? null;
  const [liveRows, setLiveRows] = useState<ReadonlyMap<string, AgentActivityRow>>(new Map());
  const [liveStatus, setLiveStatus] = useState<RunStatus | null>(null);
  const status: RunStatus = liveStatus ?? base?.status ?? 'running';
  const active = base !== null && (streaming || ACTIVE.includes(status));

  // live: the run's own stream (the same topic and access rule as the run page)
  useWsTopic(active ? `agent.run:${runId}` : null);
  useWsEvent('agent.activity.row', (p) => {
    if (p.runId === runId) setLiveRows((m) => new Map(m).set(p.row.id, p.row));
  });
  useWsEvent('agent.run.event', (p) => {
    if (p.runId !== runId) return;
    if (p.event.type === 'status' || p.event.type === 'done') setLiveStatus(p.event.status);
  });

  // rows: fetched while the run is live (counts stay right) or once the steps are opened
  const activityQ = useRunActivity(runId, base !== null && (active || open));
  const rows = useMemo(() => mergeActivity(activityQ.data ?? [], liveRows), [activityQ.data, liveRows]);

  // the reply finished streaming: the final rows and times come from the server
  const wasStreaming = useRef(streaming);
  useEffect(() => {
    if (wasStreaming.current && !streaming) {
      void Promise.all([qc.invalidateQueries({ queryKey: agentKeys.workSummary(runId) }), qc.invalidateQueries({ queryKey: agentKeys.activity(runId) })]).then(() => setLiveRows(new Map()));
    }
    wasStreaming.current = streaming;
  }, [streaming, qc, runId]);

  const now = useNow(active);
  if (!base) return null;
  const summary: AgentRunWorkSummary = activityQ.data || liveRows.size ? summarizeActivity(rows, { id: runId, status, startedAt: base.startedAt, finishedAt: base.finishedAt }) : { ...base, status };
  // a plain answer without any step needs no block; while the agent works the reply shows „Pisze…”
  if (summary.steps === 0) return null;

  return (
    <div className="mt-1 max-w-2xl" data-testid="agent-work-block">
      <SummaryLine summary={summary} active={active} open={open} now={now} panelId={panelId} onToggle={() => setOpen((o) => !o)} />
      <Announcer summary={summary} active={active} />
      {open && (
        <div id={panelId} className="mt-1 animate-pop-in rounded-lg border border-border bg-surface px-1 py-1 shadow-sm">
          {activityQ.isLoading && !rows.length ? (
            <p className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted">
              <Spinner className="size-3.5" label="Wczytuję kroki" /> Wczytuję kroki…
            </p>
          ) : activityQ.isError && !rows.length ? (
            <p className="flex flex-wrap items-center gap-2 px-2 py-1.5 text-xs text-danger">
              Nie udało się wczytać kroków.
              <button type="button" className="font-medium underline underline-offset-2" onClick={() => void activityQ.refetch()}>
                Spróbuj ponownie
              </button>
            </p>
          ) : (
            <Steps runId={runId} rows={rows} now={now} />
          )}
          <div className="flex items-center justify-between gap-3 border-t border-border px-2 pt-1.5 pb-1 text-xs">
            <span className="text-subtle tabular-nums">Start {clockTime(summary.startedAt)}</span>
            <span className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
              {/* PLQ-431: the live changes of the worktree, with line comments for the agent */}
              {changedFiles(rows) && (
                <Link
                  to="/agents/runs/$runId"
                  params={{ runId }}
                  hash="zmiany"
                  className="inline-flex items-center gap-1 font-medium text-link underline-offset-2 hover:text-link-hover hover:underline"
                >
                  Zmiany w plikach
                  <ArrowUpRight className="size-3.5" aria-hidden />
                </Link>
              )}
              <Link to="/agents/runs/$runId" params={{ runId }} className="inline-flex items-center gap-1 font-medium text-link underline-offset-2 hover:text-link-hover hover:underline">
                Pełny przebieg
                <ArrowUpRight className="size-3.5" aria-hidden />
              </Link>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

const FILE_VERBS: readonly AgentActivityVerb[] = ['edited', 'created', 'deleted'];
/** the agent wrote files in this run (its worktree changes are worth a look) */
export const changedFiles = (rows: readonly AgentActivityRow[]) => rows.some((r) => FILE_VERBS.includes(r.verb));

/** the collapsed line: state · steps · tools · time */
function SummaryLine({ summary: s, active, open, now, panelId, onToggle }: { summary: AgentRunWorkSummary; active: boolean; open: boolean; now: number; panelId: string; onToggle: () => void }) {
  const blocked = s.status === 'blocked' || s.current?.status === 'blocked';
  const failed = !active && s.status === 'failed';
  const cancelled = !active && s.status === 'cancelled';
  const elapsed = spanMs(s.startedAt, active ? null : s.finishedAt, now);
  const time = shortDuration(elapsed);
  // F7: long work goes on on the server / device when the app is closed; the person is notified at the end
  const background = active && !blocked && elapsed >= BACKGROUND_RUN_MS;
  const single = !active && s.single;
  const tools = single ? [] : s.tools;

  // the step itself when there is one to name: „Edytuje src/pay.ts” live, „Edytował src/pay.ts” for a single step
  const step = active && !blocked ? s.current : single || null;
  const lead = step ? { verb: active ? NOW[step.verb] : AGENT_ACTIVITY_VERB_LABELS[step.verb], object: step.object } : null;
  const headline = active ? (blocked ? 'Czeka na decyzję' : 'Pracuje') : stepCount(s.steps);

  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      onClick={onToggle}
      title={open ? 'Zwiń kroki' : 'Pokaż kroki agenta'}
      className={cn(
        '-ml-1.5 inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left text-xs text-muted transition-colors',
        'hover:bg-surface-2 hover:text-fg aria-expanded:bg-surface-2 aria-expanded:text-fg',
      )}
    >
      <StateIcon active={active} blocked={blocked} failed={failed} cancelled={cancelled} errors={s.errors} />
      {lead ? (
        <span className="min-w-0 truncate">
          <span className="font-medium text-fg">{lead.verb}</span>
          {lead.object && <span className="font-mono text-[11.5px]"> {lead.object}</span>}
        </span>
      ) : (
        <span className="min-w-0 truncate font-medium text-fg">{headline}</span>
      )}
      {active && s.steps > 0 && <Sep>{stepCount(s.steps)}</Sep>}
      {background && (
        <Sep className="text-fg/80">
          <span title="Możesz zamknąć aplikację — praca trwa dalej, a gdy się skończy, dostaniesz powiadomienie.">pracuje w tle</span>
        </Sep>
      )}
      {single && single.outcome && <Sep className={cn('max-w-40 truncate', single.status === 'error' && 'text-danger')}>{single.outcome}</Sep>}
      {tools.length > 0 && <ToolList tools={tools} />}
      {s.errors > 0 && !single && !failed && <Sep className="text-danger">{countOf(s.errors, 'błąd', 'błędy', 'błędów')}</Sep>}
      {failed && <Sep className="text-danger">zakończony błędem</Sep>}
      {cancelled && <Sep>przerwano</Sep>}
      {time && <Sep className="tabular-nums">{time}</Sep>}
      <ChevronRight className={cn('size-3.5 shrink-0 text-subtle transition-transform duration-150', open && 'rotate-90')} aria-hidden />
    </button>
  );
}

function Sep({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cn('shrink-0 whitespace-nowrap', className)}>
      <span className="text-subtle" aria-hidden>
        ·{' '}
      </span>
      {children}
    </span>
  );
}

/** decorative spinner (the state is in the text; `Spinner` is a status region of its own) */
function Spin({ className }: { className?: string }) {
  return <span aria-hidden className={cn('inline-block shrink-0 animate-spin rounded-full border-[1.5px] border-current border-r-transparent', className)} />;
}

function StateIcon({ active, blocked, failed, cancelled, errors }: { active: boolean; blocked: boolean; failed: boolean; cancelled: boolean; errors: number }) {
  if (active && blocked) return <Hand className="size-3.5 shrink-0 text-warning" aria-hidden />;
  if (active) return <Spin className="size-3 text-accent-hover dark:text-accent" />;
  if (failed) return <AlertTriangle className="size-3.5 shrink-0 text-danger" aria-hidden />;
  if (cancelled) return <CircleSlash className="size-3.5 shrink-0 text-subtle" aria-hidden />;
  return <Check className={cn('size-3.5 shrink-0', errors ? 'text-subtle' : 'text-success')} aria-hidden />;
}

/** up to three tools with their names (icons only on phones), then „+2” */
function ToolList({ tools }: { tools: AgentWorkTool[] }) {
  const shown = tools.slice(0, 3);
  const rest = tools.length - shown.length;
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <span className="text-subtle" aria-hidden>
        ·
      </span>
      {shown.map((t, i) => {
        const Icon = TOOL_ICONS[t.key] ?? Wrench;
        return (
          <span key={t.key} className="inline-flex items-center gap-1" title={`${t.label}: ${stepCount(t.count)}`}>
            <Icon className="size-3.5 shrink-0" aria-hidden />
            <span className="sr-only sm:not-sr-only">
              {t.label}
              {i < shown.length - 1 || rest > 0 ? ',' : ''}
            </span>
          </span>
        );
      })}
      {rest > 0 && (
        <span
          title={tools
            .slice(3)
            .map((t) => t.label)
            .join(', ')}
        >
          +{rest}
        </span>
      )}
    </span>
  );
}

/** screen readers hear the state changes (waiting, finished) — not every step, not on page load */
function Announcer({ summary: s, active }: { summary: AgentRunWorkSummary; active: boolean }) {
  const state = active ? (s.status === 'blocked' ? 'blocked' : 'active') : s.status;
  const prev = useRef(state);
  const [text, setText] = useState('');
  useEffect(() => {
    if (prev.current === state) return;
    prev.current = state;
    setText(
      state === 'blocked'
        ? 'Agent czeka na decyzję'
        : state === 'active'
          ? 'Agent pracuje'
          : state === 'failed'
            ? `Przebieg zakończony błędem po ${stepCount(s.steps)}`
            : state === 'cancelled'
              ? 'Przebieg przerwany'
              : `Agent zakończył pracę: ${stepCount(s.steps)}`,
    );
  }, [state, s.steps]);
  return (
    <span className="sr-only" role="status">
      {text}
    </span>
  );
}

// ---- the steps -----------------------------------------------------------------------------------

function Steps({ runId, rows, now }: { runId: string; rows: readonly AgentActivityRow[]; now: number }) {
  const items = useMemo(() => foldActivity(rows.filter((r) => r.verb !== 'replied')), [rows]);
  const shown = items.slice(0, MAX_ITEMS);
  return (
    <>
      <ol className="space-y-px" aria-label="Kroki agenta">
        {shown.map((item) => (
          <li key={item.key}>{item.kind === 'group' ? <Group item={item} runId={runId} now={now} /> : <Step row={item.row} runId={runId} now={now} />}</li>
        ))}
      </ol>
      {items.length > shown.length && (
        <p className="px-2 py-1 text-xs text-subtle">
          Pokazano {shown.length} z {items.length} — reszta w pełnym przebiegu.
        </p>
      )}
    </>
  );
}

function StepMeta({ row, now }: { row: AgentActivityRow; now: number }) {
  const ms = spanMs(row.startedAt, row.finishedAt, now);
  const instant = row.finishedAt !== null && ms < 50;
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-2 text-[11px] text-subtle tabular-nums">
      <time dateTime={row.startedAt} className="hidden sm:inline">
        {clockTime(row.startedAt)}
      </time>
      {!instant && <span>{shortDuration(ms)}</span>}
    </span>
  );
}

function StepIcon({ row }: { row: AgentActivityRow }) {
  if (row.status === 'running') return <Spin className="mt-0.5 size-3.5 text-muted" />;
  if (row.status === 'blocked') return <Hand className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />;
  const Icon = rowIcon(row);
  return <Icon className={cn('mt-0.5 size-3.5 shrink-0', row.status === 'error' ? 'text-danger' : 'text-muted')} aria-hidden />;
}

function StepText({ row }: { row: AgentActivityRow }) {
  const error = row.status === 'error';
  const prose = row.verb === 'thought' || row.verb === 'asked' || row.verb === 'guarded';
  const diff = row.detail && typeof row.detail.added === 'number' && (row.verb === 'edited' || row.verb === 'created');
  return (
    <span className={cn('min-w-0 flex-1 text-[13px] leading-5', row.verb === 'thought' && 'line-clamp-2')}>
      <span className={cn('font-medium', error ? 'text-danger' : 'text-fg')}>{activityVerbLabel(row)}</span>
      {row.object && <span className={cn('[overflow-wrap:anywhere]', prose ? 'text-fg' : 'font-mono text-xs')}> {row.object}</span>}
      {row.outcome &&
        (diff ? (
          <span className="font-mono text-xs whitespace-nowrap">
            {' '}
            <span className="text-success">+{row.detail!.added}</span>
            {typeof row.detail!.removed === 'number' && <span className="text-danger"> −{row.detail!.removed}</span>}
          </span>
        ) : (
          <span className={error ? 'text-danger' : 'text-muted'}>
            {row.object ? ' · ' : ': '}
            {row.outcome}
          </span>
        ))}
      {row.status === 'blocked' && <span className="text-warning"> · czeka</span>}
    </span>
  );
}

/** a tool step opens its input and output; other steps are plain lines */
function Step({ row, runId, now }: { row: AgentActivityRow; runId: string; now: number }) {
  const [open, setOpen] = useState(false);
  const ioId = useId();
  const toolUseId = row.rawRef.toolUseId;
  const line = 'flex w-full min-w-0 items-start gap-2 rounded-md px-2 py-1 text-left';
  if (!toolUseId) {
    return (
      <div className={line} data-status={row.status}>
        <StepIcon row={row} />
        <StepText row={row} />
        <StepMeta row={row} now={now} />
      </div>
    );
  }
  return (
    <div data-status={row.status}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? ioId : undefined}
        onClick={() => setOpen((o) => !o)}
        className={cn(line, 'transition-colors hover:bg-surface-2 aria-expanded:bg-surface-2')}
      >
        <StepIcon row={row} />
        <StepText row={row} />
        <StepMeta row={row} now={now} />
        <ChevronRight className={cn('mt-0.5 size-3.5 shrink-0 text-subtle transition-transform duration-150', open && 'rotate-90')} aria-hidden />
        <span className="sr-only">{open ? 'Ukryj wejście i wynik' : 'Pokaż wejście i wynik'}</span>
      </button>
      {open && (
        <div id={ioId} className="mt-1 mb-1.5 ml-7 mr-2 space-y-2">
          <ToolIO runId={runId} toolUseId={toolUseId} />
        </div>
      )}
    </div>
  );
}

function Group({ item, runId, now }: { item: Extract<ActivityItem, { kind: 'group' }>; runId: string; now: number }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const Icon = item.collapsedKind === 'search' ? Search : BookOpen;
  const first = item.rows[0]!;
  const last = item.rows.at(-1)!;
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full min-w-0 items-start gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-surface-2 aria-expanded:bg-surface-2"
      >
        {item.running ? <Spin className="mt-0.5 size-3.5 text-muted" /> : <Icon className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden />}
        <span className="min-w-0 flex-1 truncate text-[13px] leading-5">
          <span className="font-medium text-fg">{item.summary}</span>
          {!open && (
            <span className="text-muted">
              {' · '}
              {item.rows
                .slice(0, 3)
                .map((r) => r.object)
                .filter(Boolean)
                .join(', ')}
              {item.rows.length > 3 ? ', …' : ''}
            </span>
          )}
        </span>
        <StepMeta row={{ ...first, finishedAt: item.running ? null : (last.finishedAt ?? null) }} now={now} />
        <ChevronRight className={cn('mt-0.5 size-3.5 shrink-0 text-subtle transition-transform duration-150', open && 'rotate-90')} aria-hidden />
      </button>
      {open && (
        <ol id={listId} className="ml-5 space-y-px">
          {item.rows.map((r) => (
            <li key={r.id}>
              <Step row={r} runId={runId} now={now} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** input and output of one tool call, from the run's events (fetched on first open) */
function ToolIO({ runId, toolUseId }: { runId: string; toolUseId: string }) {
  const run = useRun(runId);
  const tool = useMemo(() => {
    const items = buildTranscript((run.data?.events ?? []).map((e) => e.data)).items;
    return items.find((i): i is Extract<(typeof items)[number], { kind: 'tool' }> => i.kind === 'tool' && i.id === toolUseId) ?? null;
  }, [run.data?.events, toolUseId]);
  if (run.isLoading) {
    return (
      <p className="flex items-center gap-2 text-xs text-muted">
        <Spinner className="size-3.5" label="Wczytuję" /> Wczytuję…
      </p>
    );
  }
  if (!tool) return <p className="text-xs text-muted">{run.isError ? 'Nie udało się wczytać szczegółów.' : 'Szczegóły pojawią się, gdy krok zostanie zapisany.'}</p>;
  return (
    <>
      <Clipped label="Wejście" text={pretty(tool.input)} />
      {tool.done ? <Clipped label={tool.isError ? 'Błąd' : 'Wynik'} text={pretty(tool.output) || '—'} error={tool.isError} /> : <p className="text-xs text-muted">Czeka na wynik…</p>}
    </>
  );
}

/** a long input / output is cut; „Pokaż całość” shows the rest */
function Clipped({ label, text, error = false }: { label: string; text: string; error?: boolean }) {
  const [full, setFull] = useState(false);
  const long = text.length > CLIP;
  return (
    <div>
      <p className={cn('mb-1 text-[11px] font-medium', error ? 'text-danger' : 'text-muted')}>{label}</p>
      <pre className="max-h-72 overflow-auto rounded-md bg-surface-2 p-2 font-mono text-[11.5px] leading-[1.45] break-words whitespace-pre-wrap text-fg scrollbar-thin">
        {full || !long ? text : `${text.slice(0, CLIP)}…`}
      </pre>
      {long && (
        <button type="button" onClick={() => setFull((f) => !f)} className="mt-1 text-[11px] font-medium text-link underline-offset-2 hover:text-link-hover hover:underline">
          {full ? 'Zwiń' : `Pokaż całość (${text.length.toLocaleString('pl-PL')} znaków)`}
        </button>
      )}
    </div>
  );
}
