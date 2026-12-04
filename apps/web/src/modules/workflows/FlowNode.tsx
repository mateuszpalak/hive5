import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { Badge, cn, DEFAULT_MASCOT } from '@/ui';
import type { HiveFlowNode } from './graph-utils';
import { NODE_KIND_META, stepStatusMeta } from './meta';
import { workflowsMessages } from './messages';

const { t: tr } = workflowsMessages;

const handleClass = '!size-3 !border-2 !border-surface !bg-subtle hover:!bg-accent transition-colors';

/** Card used for every node kind, in the editor and in the live run diagram. */
export const FlowNode = memo(function FlowNode({ data, selected }: NodeProps<HiveFlowNode>) {
  const meta = NODE_KIND_META[data.kind];
  const Icon = meta.icon;
  const status = data.status ? stepStatusMeta(data.status, data.deviceHold) : null;
  const StatusIcon = status?.icon;
  const errors = data.issues?.filter((i) => i.level === 'error') ?? [];
  const warnings = data.issues?.filter((i) => i.level === 'warning') ?? [];
  const compact = data.kind === 'start' || data.kind === 'end';
  const label = data.label || meta.label;
  const subtitle = data.subtitle || meta.label;
  // "The hive comes alive at work": an agent is working on this node right now
  const beeAtWork = data.kind === 'agent' && data.status === 'running';
  return (
    <div
      className={cn(
        'group relative rounded-xl border-2 bg-surface text-left shadow-sm transition-[box-shadow,border-color]',
        compact ? 'w-44 px-3 py-2' : 'w-60 px-3 py-2.5',
        status ? status.ring : 'border-border',
        selected && 'shadow-pop outline-2 outline-offset-2 outline-accent',
        !status && errors.length > 0 && 'border-danger',
      )}
      title={data.issues?.length ? data.issues.map((i) => i.message).join('\n') : `${label}: ${subtitle}${status ? ` · ${status.label}` : ''}`}
      data-status={data.status}
    >
      {beeAtWork && (
        <img
          src={DEFAULT_MASCOT}
          alt=""
          aria-hidden
          data-testid="node-bee"
          draggable={false}
          className="wf-bee pointer-events-none absolute -top-6 -right-5 size-11 drop-shadow-[0_4px_6px_rgb(80_40_0/0.25)] select-none"
        />
      )}
      {data.kind !== 'start' && <Handle type="target" position={Position.Top} className={handleClass} />}
      <div className="flex items-center gap-2.5">
        <span className={cn('grid size-8 shrink-0 place-items-center rounded-lg [&>svg]:size-4', meta.chip)}>
          <Icon />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold leading-tight text-fg">{label}</div>
          <div className="truncate text-xs leading-tight text-muted">{subtitle}</div>
        </div>
        {status && StatusIcon && (
          <StatusIcon className={cn('size-4 shrink-0', status.text, data.status === 'running' && 'animate-spin motion-reduce:animate-none')} aria-label={status.label} role="img" />
        )}
        {!status && (errors.length > 0 || warnings.length > 0) && (
          <AlertTriangle className={cn('size-4 shrink-0', errors.length ? 'text-danger' : 'text-warning')} aria-label={tr('configurationProblems')} />
        )}
      </div>
      {data.gateChanged && (
        <div className="mt-2 border-t border-border pt-1.5" data-testid="node-gate-changed">
          <Badge tone="warning">{tr('draft.gateChanged')}</Badge>
        </div>
      )}
      {status && !compact && (
        <div className="mt-2 flex items-center justify-between gap-2 border-t border-border pt-1.5 text-xs">
          <span className={cn('font-medium', data.status === 'pending' || data.status === 'skipped' ? 'text-muted' : status.text)}>{status.label}</span>
          {data.attempt && data.attempt > 1 ? (
            <span className="inline-flex items-center gap-0.5 text-subtle" title={tr('attempt')}>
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
