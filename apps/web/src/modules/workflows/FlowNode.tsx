import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { AlertTriangle, Loader2, RotateCcw } from 'lucide-react';
import { cn } from '@/ui';
import type { HiveFlowNode } from './graph-utils';
import { NODE_KIND_META, STEP_STATUS_META } from './meta';

const handleClass = '!size-3 !border-2 !border-surface !bg-subtle hover:!bg-accent transition-colors';

/** Card used for every node kind, in the editor and in the live run diagram. */
export const FlowNode = memo(function FlowNode({ data, selected }: NodeProps<HiveFlowNode>) {
  const meta = NODE_KIND_META[data.kind];
  const Icon = meta.icon;
  const status = data.status ? STEP_STATUS_META[data.status] : null;
  const errors = data.issues?.filter((i) => i.level === 'error') ?? [];
  const warnings = data.issues?.filter((i) => i.level === 'warning') ?? [];
  const compact = data.kind === 'start' || data.kind === 'end';
  return (
    <div
      className={cn(
        'group relative rounded-xl border-2 bg-surface text-left shadow-sm transition-[box-shadow,border-color]',
        compact ? 'w-44 px-3 py-2' : 'w-60 px-3 py-2.5',
        status ? status.ring : 'border-border',
        selected && 'shadow-pop outline-2 outline-offset-2 outline-accent',
        !status && errors.length > 0 && 'border-danger',
      )}
      title={data.issues?.map((i) => i.message).join('\n')}
    >
      {data.kind !== 'start' && <Handle type="target" position={Position.Top} className={handleClass} />}
      <div className="flex items-center gap-2.5">
        <span className={cn('grid size-8 shrink-0 place-items-center rounded-lg [&>svg]:size-4', meta.chip)}>
          <Icon />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold leading-tight text-fg">{data.label || meta.label}</div>
          <div className="truncate text-[11px] leading-tight text-muted">{data.subtitle || meta.label}</div>
        </div>
        {status && data.status === 'running' && <Loader2 className="size-4 shrink-0 animate-spin text-status-working" aria-label={status.label} />}
        {status && data.status !== 'running' && <span className={cn('size-2.5 shrink-0 rounded-full', status.dot)} title={status.label} aria-label={status.label} />}
        {!status && (errors.length > 0 || warnings.length > 0) && (
          <AlertTriangle className={cn('size-4 shrink-0', errors.length ? 'text-danger' : 'text-warning')} aria-label="Problemy w konfiguracji" />
        )}
      </div>
      {status && !compact && (
        <div className="mt-2 flex items-center justify-between gap-2 border-t border-border pt-1.5 text-[11px]">
          <span className={cn('font-medium', data.status === 'failed' ? 'text-danger' : data.status === 'blocked' || data.status === 'needs_review' ? 'text-warning' : 'text-muted')}>{status.label}</span>
          {data.attempt && data.attempt > 1 ? (
            <span className="inline-flex items-center gap-0.5 text-subtle" title="Próba">
              <RotateCcw className="size-3" />
              {data.attempt}
            </span>
          ) : null}
        </div>
      )}
      {data.kind !== 'end' && <Handle type="source" position={Position.Bottom} className={handleClass} />}
    </div>
  );
});

export const nodeTypes = { hive: FlowNode };
