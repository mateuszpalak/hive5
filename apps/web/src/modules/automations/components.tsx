import type { ReactNode } from 'react';
import { Activity, CalendarClock, CheckCircle2, CircleDashed, Clock, Laptop, Loader2, MinusCircle, RefreshCw, TriangleAlert, Webhook, XCircle } from 'lucide-react';
import { formatDateParts } from '@/shell';
import { Badge, Input, Select, cn, toast } from '@/ui';
import { RUN_STATUS } from './logic';
import type { RunStatus, TriggerKind } from './types';
import { automationsMessages } from './messages';

const { t: tr } = automationsMessages;

export function TriggerIcon({ kind, className }: { kind: TriggerKind; className?: string }) {
  const Icon = kind === 'schedule' ? CalendarClock : kind === 'webhook' ? Webhook : kind === 'poll' ? RefreshCw : Activity;
  return <Icon className={cn('size-4 shrink-0', className)} aria-hidden />;
}

export function RunStatusIcon({ status, className }: { status: RunStatus | null; className?: string }) {
  if (!status) return <CircleDashed className={cn('size-4 text-subtle', className)} aria-label={tr('notRunYet2')} />;
  const map = {
    running: <Loader2 className={cn('size-4 animate-spin text-info', className)} aria-label={RUN_STATUS.running.label} />,
    succeeded: <CheckCircle2 className={cn('size-4 text-success', className)} aria-label={RUN_STATUS.succeeded.label} />,
    failed: <XCircle className={cn('size-4 text-danger', className)} aria-label={RUN_STATUS.failed.label} />,
    no_changes: <MinusCircle className={cn('size-4 text-subtle', className)} aria-label={RUN_STATUS.no_changes.label} />,
    waiting: <Laptop className={cn('size-4 text-muted', className)} aria-label={RUN_STATUS.waiting.label} />,
    blocked: <TriangleAlert className={cn('size-4 text-muted', className)} aria-label={RUN_STATUS.blocked.label} />,
  } satisfies Record<RunStatus, ReactNode>;
  return map[status];
}

export function RunStatusBadge({ status }: { status: RunStatus }) {
  const s = RUN_STATUS[status];
  return (
    <Badge tone={s.tone}>
      <RunStatusIcon status={status} className="size-3" />
      {s.label}
    </Badge>
  );
}

export function NextRun({ iso }: { iso: string | null | undefined }) {
  if (!iso) return null;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted">
      <Clock className="size-3" aria-hidden />
      {tr('nextRun', { when: formatDateParts(iso, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) })}
    </span>
  );
}

/** Clickable `{{variable}}` chips: copy the token to the clipboard. */
export function VariableChips({ variables, onInsert }: { variables: string[]; onInsert?: (token: string) => void }) {
  if (variables.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {variables.map((v) => (
        <button
          key={v}
          type="button"
          className="rounded-md border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-muted transition-colors hover:border-accent hover:text-fg"
          onClick={() => {
            const token = `{{${v}}}`;
            if (onInsert) onInsert(token);
            else void navigator.clipboard?.writeText(token).then(() => toast.success(tr('copied', { token })));
          }}
        >
          {`{{${v}}}`}
        </button>
      ))}
    </div>
  );
}

/**
 * Select from a list when the providing module is available, otherwise a plain text input for an
 * id or `{{template}}` (e.g. while the chat module is not installed).
 */
export function EntityPicker({
  id,
  value,
  onChange,
  items,
  placeholder,
  emptyLabel,
  allowTemplate,
  extra,
  invalid,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  items: { id: string; label: string }[] | null;
  placeholder: string;
  emptyLabel?: string;
  allowTemplate?: { value: string; label: string }[];
  extra?: ReactNode;
  invalid?: boolean;
}) {
  if (items === null) {
    return (
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={tr('idOrVariable', { placeholder, variable: `{{${tr('variableWord')}}}` })}
        aria-invalid={invalid || undefined}
        className="font-mono text-xs"
      />
    );
  }
  const known = items.some((i) => i.id === value) || allowTemplate?.some((t) => t.value === value) || value === '';
  return (
    <div className="flex gap-2">
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={invalid || undefined}>
        <option value="">{emptyLabel ?? placeholder}</option>
        {allowTemplate?.map((t) => (
          <option key={t.value} value={t.value}>
            {t.label}
          </option>
        ))}
        {items.map((i) => (
          <option key={i.id} value={i.id}>
            {i.label}
          </option>
        ))}
        {!known && <option value={value}>{value}</option>}
      </Select>
      {extra}
    </div>
  );
}

/** a quiet option tile's look (D69): `bg-surface`, a faint stroke; the chosen one gets the honey stroke, never a tinted fill */
export function optionTileClass(selected: boolean): string {
  return cn(
    'flex min-h-control-lg min-w-0 items-center gap-2 rounded-lg border bg-surface px-3 py-1.5 text-left text-sm font-medium text-fg transition-colors duration-(--motion-exit) outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted',
    selected ? 'border-accent ring-1 ring-accent/40' : 'border-border-faint enabled:hover:border-border enabled:hover:bg-hover',
  );
}

/**
 * A choice of one from a few options as quiet tiles (a radio group): the trigger kind, the schedule
 * type. Arrow keys move the choice like native radios; only the chosen tile is a tab stop.
 */
export function OptionTiles<T extends string>({
  label,
  value,
  onChange,
  options,
  className,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { id: T; label: ReactNode; icon?: ReactNode }[];
  className?: string;
}) {
  const move = (from: number, dir: 1 | -1, el: HTMLElement) => {
    const next = (from + dir + options.length) % options.length;
    onChange(options[next]!.id);
    (el.parentElement?.children[next] as HTMLElement | undefined)?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className={cn('grid gap-2', className)}>
      {options.map((o, i) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          tabIndex={value === o.id ? 0 : -1}
          onClick={() => onChange(o.id)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
              e.preventDefault();
              move(i, 1, e.currentTarget);
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
              e.preventDefault();
              move(i, -1, e.currentTarget);
            }
          }}
          className={optionTileClass(value === o.id)}
        >
          {o.icon}
          <span className="min-w-0 truncate">{o.label}</span>
        </button>
      ))}
    </div>
  );
}
