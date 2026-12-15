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

const SHORT_KIND: Partial<Record<FlowNodeData['kind'], 'kindShort.approval' | 'kindShort.human_task' | 'kindShort.decision'>> = {
  approval: 'kindShort.approval',
  human_task: 'kindShort.human_task',
  decision: 'kindShort.decision',
};

function kindLine(data: FlowNodeData): string {
  const short = SHORT_KIND[data.kind];
  const kind = short ? rt(short) : NODE_KIND_META[data.kind].label;
  if (data.kind === 'start' || data.kind === 'end') return data.subtitle ?? '';
  return data.subtitle && data.subtitle !== kind ? `${kind} · ${data.subtitle}` : kind;
}

function RunNode({ data, selected }: { data: FlowNodeData; selected: boolean }) {
  const meta = NODE_KIND_META[data.kind];
  const Icon = meta.icon;
  const status = stepStatusMeta(data.status ?? 'pending', data.deviceHold);
  const label = data.label || meta.label;
  const line = kindLine(data);
  const agentSlug = typeof data.config['agentSlug'] === 'string' ? data.config['agentSlug'] : null;
  return (
    <div
      className={cn(
        'group relative flex h-[52px] w-[300px] items-center gap-2.5 rounded-lg border bg-bg px-3 text-left transition-[border-color,box-shadow] duration-(--motion-normal)',
        selected || data.waitingForYou ? 'border-honey shadow-ring-honey' : 'border-line-strong hover:border-subtle',
        data.status === 'skipped' && !selected && 'border-dashed opacity-70',
      )}
      title={`${label}${line ? `: ${line}` : ''} · ${status.label}`}
      data-status={data.status}
      data-waiting-for-you={data.waitingForYou || undefined}
    >
      {data.kind === 'agent' && data.status === 'running' && (
        <span className="pointer-events-none absolute -top-4 -right-4" data-testid="node-bee" aria-hidden>
          <Avatar kind="agent" name={data.subtitle || label} slug={agentSlug} size="md" mood="working" />
        </span>
      )}
      {data.kind !== 'start' && <Handle type="target" position={Position.Top} className={handleClass} />}
      <span className={cn('grid size-6.5 shrink-0 place-items-center rounded-sm [&>svg]:size-3.5', meta.chip)}>
        <Icon />
      </span>
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-sm font-medium text-ink">{label}</span>
        {line && <span className="mt-0.5 block truncate text-small text-muted">{line}</span>}
      </span>
      <StatusWord data={data} />
      {data.kind !== 'end' && <Handle type="source" position={Position.Bottom} className={handleClass} />}
    </div>
  );
}

export const FlowNode = memo(function FlowNode({ data, selected }: NodeProps<HiveFlowNode>) {
  if (data.status) return <RunNode data={data} selected={!!selected} />;
  const meta = NODE_KIND_META[data.kind];
  const Icon = meta.icon;
  const compact = data.kind === 'start' || data.kind === 'end';
  const label = data.label || meta.label;
  const subtitle = data.subtitle || meta.label;
  return (
    <div
      className={cn(
        'group relative rounded-lg border bg-bg px-3 py-2.5 text-left transition-[border-color,box-shadow] duration-(--motion-normal)',
        compact ? 'w-44' : 'w-60',
        selected ? 'border-honey shadow-ring-honey' : 'border-line-strong hover:border-subtle',
      )}
      title={data.issues?.length ? data.issues.map((i) => i.message).join('\n') : `${label}: ${subtitle}`}
    >
      {data.kind !== 'start' && <Handle type="target" position={Position.Top} className={handleClass} />}
      <div className="flex items-center gap-2.5">
        <span className={cn('grid size-6.5 shrink-0 place-items-center rounded-sm [&>svg]:size-3.5', meta.chip)}>
          <Icon />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm leading-tight font-medium text-ink">{label}</div>
          {(!compact || data.subtitle) && <div className="mt-0.5 truncate text-xs leading-tight text-muted">{subtitle}</div>}
        </div>
      </div>
      {data.issues && data.issues.length > 0 && <IssueLine issues={data.issues} />}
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
