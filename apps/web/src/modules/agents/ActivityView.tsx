import { useId, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  ChevronRight,
  FilePen,
  FilePlus,
  FileX,
  FlaskConical,
  Globe,
  Hand,
  ListChecks,
  MessageSquare,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  Users,
  Wrench,
} from 'lucide-react';
import type { AgentActivityRow, AgentActivityVerb } from '@hive/contracts';
import { formatTime } from '@/shell';
import { Badge, cn, Collapse, Spinner } from '@/ui';
import { foldActivity, type ActivityItem } from './activity';
import { activityObject, activityOutcome, activityVerbText } from './format';
import { agentsMessages } from './messages';
import { runMessages } from './run.messages';
import type { ToolItem } from './tool-data';
import { ToolData } from './ToolData';

const { t } = agentsMessages;

export const ICONS: Record<AgentActivityVerb, typeof Wrench> = {
  read: BookOpen,
  searched: Search,
  edited: FilePen,
  created: FilePlus,
  deleted: FileX,
  ran: SquareTerminal,
  tested: FlaskConical,
  fetched: Globe,
  called: Wrench,
  delegated: Users,
  asked: Hand,
  allowed: ShieldCheck,
  replied: MessageSquare,
  thought: Sparkles,
  guarded: ShieldAlert,
  failed: AlertTriangle,
};

function RowTime({ at }: { at: string | undefined }) {
  if (!at) return null;
  return (
    <time dateTime={at} className="hidden w-16 shrink-0 pt-px font-mono text-xs whitespace-nowrap text-subtle tabular-nums sm:block">
      {formatTime(at, { hour: '2-digit', minute: '2-digit' })}
    </time>
  );
}

const QUOTED = /^(.*?)\s*"([\s\S]+)"$/;

function ApprovalObject({ text }: { text: string }) {
  const m = QUOTED.exec(text);
  if (!m) return <span className="font-mono text-xs break-all text-ink">{text}</span>;
  return (
    <>
      {m[1] && <span className="text-muted">{m[1]} </span>}
      <span className="font-mono text-xs break-all text-ink">{m[2]}</span>
    </>
  );
}

const OPENABLE =
  'w-full rounded-sm text-left transition-colors duration-(--motion-exit) hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none pointer-coarse:min-h-touch';
const rowClass = (nested: boolean) => cn('flex min-w-0 items-start gap-3 text-sm', nested ? 'px-2 py-1.5' : 'min-h-9 px-1 py-2');

function RowContent({ row, nested }: { row: AgentActivityRow; nested: boolean }) {
  const Icon = row.object === 'task list' ? ListChecks : (ICONS[row.verb] ?? Wrench);
  const error = row.status === 'error';
  const object = activityObject(row);
  const outcome = activityOutcome(row);
  const diff = row.detail && typeof row.detail.added === 'number' && (row.verb === 'edited' || row.verb === 'created');
  const outcomeText = diff ? (
    <span className="font-mono text-xs tabular-nums">
      <span className="text-done">+{row.detail!.added}</span>
      {typeof row.detail!.removed === 'number' && <span className="text-danger"> −{row.detail!.removed}</span>}
    </span>
  ) : error ? (
    <Badge tone="danger">{outcome}</Badge>
  ) : (
    <span className={cn('font-mono text-xs [overflow-wrap:anywhere]', row.status === 'blocked' ? 'text-on-waiting' : 'text-subtle')}>{outcome}</span>
  );
  const approvalStep = row.verb === 'asked' && Boolean(row.detail?.forRowId);
  const prose = row.verb === 'thought' || row.verb === 'replied' || row.verb === 'guarded' || (row.verb === 'asked' && !approvalStep);
  return (
    <>
      {!nested && <RowTime at={row.startedAt} />}
      <span className="mt-0.5 shrink-0" aria-hidden>
        {row.status === 'running' ? <Spinner className="size-3.5" /> : <Icon className={cn('size-3.5', error ? 'text-danger' : row.status === 'blocked' ? 'text-on-waiting' : 'text-subtle')} />}
      </span>
      <span className={cn('min-w-0 flex-1 [overflow-wrap:anywhere]', (row.verb === 'thought' || row.verb === 'replied') && 'line-clamp-2')}>
        <span className="text-muted">
          {activityVerbText(row)}
          {(row.verb === 'asked' || row.verb === 'allowed') && row.object ? ':' : ''}
        </span>
        {row.object && (
          <> {approvalStep && object ? <ApprovalObject text={object} /> : <span className={cn('text-ink', prose ? '[overflow-wrap:anywhere]' : 'font-mono text-xs break-all')}>{object}</span>}</>
        )}
        {outcome && !row.object && (
          <>
            <span className="text-subtle">: </span>
            <span className={error ? 'text-ink' : 'text-muted'}>{outcome}</span>
          </>
        )}
      </span>
      {outcome && row.object && <span className="max-w-[40%] shrink-0 text-right">{outcomeText}</span>}
    </>
  );
}

function Row({ row, tool, nested = false }: { row: AgentActivityRow; tool: ToolItem | undefined; nested?: boolean }) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const panelId = useId();
  if (!tool) {
    return (
      <div className={rowClass(nested)} data-status={row.status}>
        <RowContent row={row} nested={nested} />
      </div>
    );
  }
  const open = chosen ?? row.status === 'error';
  return (
    <div data-status={row.status}>
      <button type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setChosen(!open)} className={cn(rowClass(nested), OPENABLE)}>
        <RowContent row={row} nested={nested} />
        <ChevronRight className={cn('mt-0.5 size-4 shrink-0 text-subtle transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />
        <span className="sr-only">{open ? runMessages.t('work.hideIo') : runMessages.t('work.showIo')}</span>
      </button>
      <Collapse open={open} id={panelId}>
        <div className={cn('pr-1 pb-3', nested ? 'pl-8' : 'pl-7 sm:pl-[6.625rem]')}>
          <ToolData tool={tool} />
        </div>
      </Collapse>
    </div>
  );
}

function Group({ item, tools }: { item: Extract<ActivityItem, { kind: 'group' }>; tools: ReadonlyMap<string, ToolItem> }) {
  const [open, setOpen] = useState(false);
  const Icon = item.collapsedKind === 'search' ? Search : BookOpen;
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex min-h-9 w-full items-center gap-3 rounded-sm px-1 py-2 text-left text-sm transition-colors duration-(--motion-exit) hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none"
      >
        <RowTime at={item.rows[0]?.startedAt} />
        {item.running ? <Spinner className="size-3.5 shrink-0" /> : <Icon className="size-3.5 shrink-0 text-subtle" aria-hidden />}
        <span className="min-w-0 flex-1 truncate text-muted">
          <span className="text-ink">{item.summary}</span>
          {!open && (
            <span className="truncate">
              {' · '}
              {item.rows
                .slice(0, 3)
                .map((r) => activityObject(r))
                .filter(Boolean)
                .join(', ')}
              {item.rows.length > 3 ? ', …' : ''}
            </span>
          )}
        </span>
        <ChevronRight className={cn('size-4 shrink-0 text-subtle transition-transform', open && 'rotate-90')} aria-hidden />
      </button>
      <Collapse open={open}>
        <div className="mb-1.5 ml-6 border-l border-line pl-2 sm:ml-[5.75rem]">
          {item.rows.map((r) => (
            <Row key={r.id} row={r} tool={tools.get(r.id)} nested />
          ))}
        </div>
      </Collapse>
    </div>
  );
}

const NO_TOOLS: ReadonlyMap<string, ToolItem> = new Map();

export function ActivityView({ rows, tools = NO_TOOLS, loading = false }: { rows: readonly AgentActivityRow[]; tools?: ReadonlyMap<string, ToolItem>; loading?: boolean }) {
  const items = useMemo(() => foldActivity(rows), [rows]);
  const errors = rows.filter((r) => r.status === 'error');
  if (loading && !rows.length) return <Spinner className="size-5" />;
  if (!rows.length) return <p className="text-sm text-muted">{t('activity.none')}</p>;
  return (
    <div className="space-y-2" aria-label={t('activity.label')}>
      {errors.length > 0 && (
        <p role="status" className="flex items-center gap-2 text-sm font-medium text-fg">
          <AlertTriangle className="size-4 text-danger" aria-hidden />
          {errors.length === 1 ? t('activity.oneError') : t('activity.errors', { count: errors.length })}
        </p>
      )}
      <ul role="list" className="divide-y divide-line border-y border-line">
        {items.map((item) => (
          <li key={item.key}>{item.kind === 'group' ? <Group item={item} tools={tools} /> : <Row row={item.row} tool={tools.get(item.row.id)} />}</li>
        ))}
      </ul>
    </div>
  );
}
