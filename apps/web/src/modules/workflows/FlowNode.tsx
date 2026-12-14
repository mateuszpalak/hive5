import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { RotateCcw, TriangleAlert, XCircle } from 'lucide-react';
import { Avatar, Badge, cn } from '@/ui';
import type { FlowNodeData, HiveFlowNode } from './graph-utils';
import { NODE_KIND_META, stepStatusMeta } from './meta';
import { workflowsMessages } from './messages';
import { runMessages } from './run/run-messages';

const { t: tr } = workflowsMessages;
const { t: rt } = runMessages;

const handleClass = '!size-2.5 !border-2 !border-bg !bg-subtle hover:!bg-honey transition-colors';

function StatusWord({ data }: { data: FlowNodeData }) {
  if (!data.status) return null;
  const status = stepStatusMeta(data.status, data.deviceHold);
  const waiting = data.status === 'blocked' && !data.deviceHold;
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap', waiting ? 'text-on-waiting' : 'text-muted')} data-testid="node-status">
      <span className={cn('size-1.5 shrink-0 rounded-full motion-reduce:animate-none', status.dot)} aria-hidden />
      {data.waitingForYou ? rt('waitingForYou') : status.label}
      {data.attempt && data.attempt > 1 ? (
        <span className="inline-flex items-center gap-0.5 font-mono text-subtle" title={tr('attempt')}>
          <RotateCcw className="size-3" aria-hidden />
          {data.attempt}
        </span>
      ) : null}
    </span>
  );
}

function IssueLine({ issues }: { issues: NonNullable<FlowNodeData['issues']> }) {
  const error = issues.find((i) => i.level === 'error');
  const first = error ?? issues[0];
  if (!first) return null;
  const Icon = error ? XCircle : TriangleAlert;
  return (
    <div className="mt-1.5 flex items-center gap-1.5 text-xs text-ink">
      <Icon className={cn('size-3.5 shrink-0', error ? 'text-danger' : 'text-muted')} aria-label={tr('configurationProblems')} role="img" />
      <span className="truncate">{first.message}</span>
      {issues.length > 1 && <span className="shrink-0 font-mono text-subtle">+{issues.length - 1}</span>}
    </div>
  );
}

export const FlowNode = memo(function FlowNode({ data, selected }: NodeProps<HiveFlowNode>) {
  const meta = NODE_KIND_META[data.kind];
  const Icon = meta.icon;
  const status = data.status ? stepStatusMeta(data.status, data.deviceHold) : null;
  const compact = data.kind === 'start' || data.kind === 'end';
  const label = data.label || meta.label;
  const subtitle = data.subtitle || meta.label;
  const beeAtWork = data.kind === 'agent' && data.status === 'running';
  const agentSlug = typeof data.config['agentSlug'] === 'string' ? data.config['agentSlug'] : null;
  return (
    <div
      className={cn(
        'group relative rounded-lg border bg-bg px-3 py-2.5 text-left transition-[border-color,box-shadow] duration-(--motion-normal)',
        compact ? 'w-44' : 'w-60',
        selected || data.waitingForYou ? 'border-honey shadow-ring-honey' : 'border-line-strong hover:border-subtle',
        data.status === 'skipped' && !selected && 'border-dashed opacity-70',
      )}
      title={data.issues?.length ? data.issues.map((i) => i.message).join('\n') : `${label}: ${subtitle}${status ? ` · ${status.label}` : ''}`}
      data-status={data.status}
      data-waiting-for-you={data.waitingForYou || undefined}
    >
      {beeAtWork && (
        <span className="pointer-events-none absolute -top-4 -right-4" data-testid="node-bee" aria-hidden>
          <Avatar kind="agent" name={subtitle} slug={agentSlug} size="md" mood="working" />
        </span>
      )}
      {data.kind !== 'start' && <Handle type="target" position={Position.Top} className={handleClass} />}
      <div className="flex items-center gap-2.5">
        <span className={cn('grid size-6.5 shrink-0 place-items-center rounded-sm [&>svg]:size-3.5', meta.chip)}>
          <Icon />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm leading-tight font-medium text-ink">{label}</div>
          {(!compact || data.subtitle || status) && (
            <div className="mt-0.5 flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-xs leading-tight text-muted">{!compact || data.subtitle ? subtitle : ''}</span>
              {status && <StatusWord data={data} />}
            </div>
          )}
        </div>
      </div>
      {!status && data.issues && data.issues.length > 0 && <IssueLine issues={data.issues} />}
      {data.gateChanged && (
        <div className="mt-2 border-t border-line pt-1.5" data-testid="node-gate-changed">
          <Badge tone="warning">{tr('draft.gateChanged')}</Badge>
        </div>
      )}
      {data.kind !== 'end' && <Handle type="source" position={Position.Bottom} className={handleClass} />}
    </div>
  );
});

export const nodeTypes = { hive: FlowNode };
