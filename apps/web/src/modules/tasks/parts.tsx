import { useCallback, useMemo, type HTMLAttributes } from 'react';
import { Minus, SignalHigh, SignalLow, SignalMedium, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { Actor, Id, TaskPriority, TaskSourceKind } from '@hive/contracts';
import { Avatar, Badge, cn } from '@/ui';
import { useAssignees } from './api';
import { PRIORITY_LABEL, PRIORITY_TONE, SOURCE_LABEL } from './format';
import type { AssigneeOption } from './types';
import { tasksMessages } from './messages';

const { t } = tasksMessages;

const PRIORITY_ICON: Record<TaskPriority, LucideIcon> = {
  urgent: TriangleAlert,
  high: SignalHigh,
  medium: SignalMedium,
  low: SignalLow,
  none: Minus,
};

export function PriorityIcon({ priority, className }: { priority: TaskPriority; className?: string }) {
  const Icon = PRIORITY_ICON[priority];
  return <Icon aria-label={t('priority2', { value: PRIORITY_LABEL[priority] })} className={cn('size-4 shrink-0', PRIORITY_TONE[priority], className)} />;
}

/** Linear logomark-ish glyph (simple, theme aware). */
export function LinearGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={cn('size-3.5', className)} fill="currentColor">
      <path d="M2.9 13.6a9.2 9.2 0 0 0 7.5 7.5L2.9 13.6Zm-.4-2.9 10.8 10.8c.7-.1 1.3-.2 2-.5L3 8.7c-.3.7-.4 1.3-.5 2Zm1.4-3.9 13.3 13.3c.5-.3 1-.7 1.4-1.1L5 5.4c-.4.4-.8.9-1.1 1.4Zm2.6-2.7a9.5 9.5 0 0 1 13.4 13.4L6.5 4.1Z" />
    </svg>
  );
}

export function SourceBadge({ kind, className }: { kind: TaskSourceKind; className?: string }) {
  if (kind === 'hive') return null;
  return (
    <Badge className={cn('gap-1', className)} title={t('source', { value: SOURCE_LABEL[kind] })}>
      {kind === 'linear' && <LinearGlyph />}
      {SOURCE_LABEL[kind]}
    </Badge>
  );
}

/**
 * A small meta chip on a card or a property (labels, due date, board): 20 px, the faint stroke,
 * 11 px muted text, a 12 px icon. Static metadata, so not a pill (docs/DESIGN.md "Three control heights").
 */
export function MetaChip({ children, className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      className={cn(
        'inline-flex h-5 max-w-40 min-w-0 items-center gap-1 rounded-md border border-border-faint bg-fill px-1.5 text-xs font-medium whitespace-nowrap text-muted [&>svg]:size-3 [&>svg]:shrink-0',
        className,
      )}
      {...rest}
    >
      {children}
    </span>
  );
}

export function LabelChip({ label, onRemove }: { label: string; onRemove?: () => void }) {
  return (
    <MetaChip>
      <span className="truncate">{label}</span>
      {onRemove && (
        <button type="button" onClick={onRemove} className="-mr-0.5 rounded-sm px-0.5 text-subtle hover:text-danger" aria-label={t('removeLabel', { label })}>
          ×
        </button>
      )}
    </MetaChip>
  );
}

/** Lookup of users/agents by actor, backed by the assignees query. */
export function useActorLookup() {
  const { data } = useAssignees();
  const map = useMemo(() => {
    const m = new Map<string, AssigneeOption>();
    for (const o of [...(data?.users ?? []), ...(data?.agents ?? [])]) m.set(`${o.kind}:${o.id}`, o);
    return m;
  }, [data]);
  const find = useCallback((actor: Actor | null | undefined): AssigneeOption | null => (actor && actor.kind !== 'system' ? (map.get(`${actor.kind}:${actor.id}`) ?? null) : null), [map]);
  const name = useCallback((kind: 'user' | 'agent', id: Id) => map.get(`${kind}:${id}`)?.name ?? (kind === 'agent' ? 'Agent' : t('user')), [map]);
  return { find, name, options: data };
}

export function ActorAvatar({ actor, size = 'xs', className }: { actor: Actor | null; size?: 'xs' | 'sm' | 'md'; className?: string }) {
  const { find } = useActorLookup();
  if (!actor) return null;
  if (actor.kind === 'system') return <Avatar name="Hive5" src="🐝" size={size} kind="agent" {...(className ? { className } : {})} />;
  const opt = find(actor);
  return (
    <Avatar
      name={opt?.name ?? (actor.kind === 'agent' ? 'Agent' : '?')}
      src={opt?.avatar ?? null}
      size={size}
      kind={actor.kind}
      {...(opt?.status ? { status: opt.status } : {})}
      {...(className ? { className } : {})}
    />
  );
}

export function actorDisplayName(actor: Actor | null, lookup: ReturnType<typeof useActorLookup>): string {
  if (!actor) return t('unassigned');
  if (actor.kind === 'system') return 'Hive5';
  return lookup.find(actor)?.name ?? (actor.kind === 'agent' ? 'Agent' : t('user'));
}
