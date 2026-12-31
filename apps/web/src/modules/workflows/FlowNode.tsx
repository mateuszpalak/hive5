import { memo, useState } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { RotateCcw, TriangleAlert, XCircle } from 'lucide-react';
import { Avatar, Badge, cn } from '@/ui';
import { useStepEntrance } from './graph-entrance';
import type { FlowNodeData, HiveFlowNode } from './graph-utils';
import { NODE_KIND_META, stepStatusMeta } from './meta';
import { workflowsMessages } from './messages';
import { runMessages } from './run/run-messages';

const { t: tr } = workflowsMessages;
const { t: rt } = runMessages;

const handleClass = '!size-2.5 !border-2 !border-bg !bg-subtle hover:!bg-honey transition-colors';

type Reaction = 'finished' | 'failed';

function useStatusReaction(status: FlowNodeData['status']): { changes: number; reaction: Reaction | null } {
  const [seen, setSeen] = useState({ status, changes: 0 });
  if (seen.status !== status) setSeen({ status, changes: seen.changes + 1 });
  const { changes } = seen;
  if (!changes) return { changes, reaction: null };
  return { changes, reaction: status === 'succeeded' ? 'finished' : status === 'failed' ? 'failed' : null };
}

function StatusWord({ data, changes }: { data: FlowNodeData; changes: number }) {
  if (!data.status) return null;
  const status = stepStatusMeta(data.status, data.deviceHold);
  const waiting = data.status === 'blocked' && !data.deviceHold;
  return (
    <span
      key={changes}
      className={cn('inline-flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap', waiting ? 'text-on-waiting' : 'text-muted', changes > 0 && 'wf-status-change')}
      data-testid="node-status"
    >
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

function RunNode({ id, data, selected }: { id: string; data: FlowNodeData; selected: boolean }) {
  const entrance = useStepEntrance(id);
  const { changes, reaction } = useStatusReaction(data.status);
  const meta = NODE_KIND_META[data.kind];
  const Icon = meta.icon;
  const status = stepStatusMeta(data.status ?? 'pending', data.deviceHold);
  const label = data.label || meta.label;
  const line = kindLine(data);
  const agentSlug = typeof data.config['agentSlug'] === 'string' ? data.config['agentSlug'] : null;
  return (
    <div className="group relative">
      {data.kind !== 'start' && <Handle type="target" position={Position.Top} className={cn(handleClass, 'wf-handle-enter')} style={entrance.style} />}
      <div className={entrance.className} style={entrance.style}>
        <div key={reaction === 'failed' ? changes : 'steady'} className={cn('relative isolate', reaction === 'failed' && 'wf-step-failed')}>
          {data.status === 'running' && (
            <span className="wf-running" aria-hidden>
              <span />
            </span>
          )}
          {data.waitingForYou && <span className="wf-waiting" aria-hidden />}
          {reaction === 'finished' && <span key={changes} className="wf-finished" data-testid="node-finished" aria-hidden />}
          <div
            className={cn(
              'relative flex h-[52px] w-[300px] items-center gap-2.5 rounded-lg border bg-bg px-3 text-left transition-[border-color,box-shadow] duration-(--motion-normal)',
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
            <span className={cn('grid size-6.5 shrink-0 place-items-center rounded-sm [&>svg]:size-3.5', meta.chip)}>
              <Icon />
            </span>
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-sm font-medium text-ink">{label}</span>
              {line && <span className="mt-0.5 block truncate text-small text-muted">{line}</span>}
            </span>
            <StatusWord data={data} changes={changes} />
          </div>
        </div>
      </div>
      {data.kind !== 'end' && <Handle type="source" position={Position.Bottom} className={cn(handleClass, 'wf-handle-enter')} style={entrance.style} />}
    </div>
  );
}

export const FlowNode = memo(function FlowNode({ id, data, selected }: NodeProps<HiveFlowNode>) {
  return data.status ? <RunNode id={id} data={data} selected={!!selected} /> : <EditorNode id={id} data={data} selected={!!selected} />;
});

function EditorNode({ id, data, selected }: { id: string; data: FlowNodeData; selected: boolean }) {
  const entrance = useStepEntrance(id);
  const meta = NODE_KIND_META[data.kind];
  const Icon = meta.icon;
  const compact = data.kind === 'start' || data.kind === 'end';
  const label = data.label || meta.label;
  const subtitle = data.subtitle || meta.label;
  return (
    <div className="group relative">
      {data.kind !== 'start' && <Handle type="target" position={Position.Top} className={cn(handleClass, 'wf-handle-enter')} style={entrance.style} />}
      <div
        style={entrance.style}
        className={cn(
          entrance.className,
          'rounded-lg border bg-bg px-3 py-2.5 text-left transition-[border-color,box-shadow] duration-(--motion-normal)',
          compact ? 'w-44' : 'w-60',
          selected ? 'border-honey shadow-ring-honey' : 'border-line-strong hover:border-subtle',
        )}
        title={data.issues?.length ? data.issues.map((i) => i.message).join('\n') : `${label}: ${subtitle}`}
      >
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
      </div>
      {data.kind !== 'end' && <Handle type="source" position={Position.Bottom} className={cn(handleClass, 'wf-handle-enter')} style={entrance.style} />}
    </div>
  );
}

export const nodeTypes = { hive: FlowNode };
