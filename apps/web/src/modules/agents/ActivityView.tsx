import { useMemo, useState } from 'react';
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
import { Badge, cn, Collapse, ListGroup, Spinner } from '@/ui';
import { foldActivity, type ActivityItem } from './activity';
import { activityObject, activityOutcome, activityVerbText } from './format';
import { agentsMessages } from './messages';

const { t } = agentsMessages;

/** PLAN §15.1 p.13: the run as readable rows "action · object · result". */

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

/** "Edited" + "src/pay.ts" + "+12 −3" */
function RowLine({ row, nested = false }: { row: AgentActivityRow; nested?: boolean }) {
  const Icon = row.object === 'task list' ? ListChecks : (ICONS[row.verb] ?? Wrench);
  const error = row.status === 'error';
  const object = activityObject(row);
  const outcome = activityOutcome(row);
  const diff = row.detail && typeof row.detail.added === 'number' && (row.verb === 'edited' || row.verb === 'created');
  return (
    // D15: a row is never tinted by its state; a failed step has the red icon and its outcome as a chip
    <div className={cn('flex min-w-0 items-start gap-2 text-sm', nested ? 'px-2 py-1.5' : 'px-4 py-2')} data-status={row.status}>
      <span className="mt-0.5 shrink-0" aria-hidden>
        {row.status === 'running' ? <Spinner className="size-4" /> : <Icon className={cn('size-4', error ? 'text-danger' : row.status === 'blocked' ? 'text-waiting-ink' : 'text-muted')} />}
      </span>
      <span className={cn('min-w-0 flex-1', (row.verb === 'thought' || row.verb === 'replied') && 'line-clamp-2')}>
        <span className="font-medium text-fg">
          {activityVerbText(row)}
          {(row.verb === 'asked' || row.verb === 'allowed') && row.object ? ':' : ''}
        </span>
        {row.object && (
          <>
            {' '}
            <span className={cn('break-all', row.verb === 'thought' || row.verb === 'replied' || row.verb === 'asked' || row.verb === 'guarded' ? '' : 'font-mono text-[13px]')}>{object}</span>
          </>
        )}
        {outcome && (
          <>
            {/* "Ran echo smoke · OK"; without an object: "Replied: text" */}
            {row.object ? <span className="text-subtle"> · </span> : <span className="text-subtle">: </span>}
            {diff ? (
              <span className="font-mono text-[13px]">
                <span className="text-success">+{row.detail!.added}</span>
                {typeof row.detail!.removed === 'number' && <span className="text-danger"> −{row.detail!.removed}</span>}
              </span>
            ) : error && row.object ? (
              // a short result ("2 errors") is the chip; a whole message stays text
              <Badge tone="danger" className="align-text-bottom">
                {outcome}
              </Badge>
            ) : (
              <span className={error ? 'text-fg' : 'text-muted'}>{outcome}</span>
            )}
          </>
        )}
      </span>
    </div>
  );
}

function Group({ item }: { item: Extract<ActivityItem, { kind: 'group' }> }) {
  const [open, setOpen] = useState(false);
  const Icon = item.collapsedKind === 'search' ? Search : BookOpen;
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm transition-colors duration-(--motion-exit) hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none"
      >
        {item.running ? <Spinner className="size-4 shrink-0" /> : <Icon className="size-4 shrink-0 text-muted" aria-hidden />}
        <span className="min-w-0 flex-1 text-muted">
          <span className="font-medium text-fg">{item.summary}</span>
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
        <div className="mb-1.5 ml-6 border-l border-border-faint pl-2">
          {item.rows.map((r) => (
            <RowLine key={r.id} row={r} nested />
          ))}
        </div>
      </Collapse>
    </div>
  );
}

export function ActivityView({ rows, loading = false }: { rows: readonly AgentActivityRow[]; loading?: boolean }) {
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
      {/* D69: the steps are one grouped list (faint well, hairlines between rows) */}
      <ListGroup>
        {items.map((item) => (
          <li key={item.key}>{item.kind === 'group' ? <Group item={item} /> : <RowLine row={item.row} />}</li>
        ))}
      </ListGroup>
    </div>
  );
}
