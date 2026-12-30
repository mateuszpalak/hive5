import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react';
import { cn } from '@/ui';
import { HIVE_EDGE, labelPosition, loopBackPath, type HiveFlowEdge } from './graph-utils';

export const FlowEdge = memo(function FlowEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, label, style, markerEnd, data, selected }: EdgeProps<HiveFlowEdge>) {
  const loop = loopBackPath({ x: sourceX, y: sourceY }, { x: targetX, y: targetY });
  const [bezier] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  const path = data?.route?.path ?? loop?.path ?? bezier;
  const pos = data?.route?.label ?? loop?.label ?? labelPosition({ x: sourceX, y: sourceY }, { x: targetX, y: targetY }, data?.labelPlacement ?? { t: 0.5, shift: 0 });
  const color = typeof style?.stroke === 'string' ? style.stroke : undefined;
  return (
    <>
      <BaseEdge id={id} path={path} {...(style ? { style } : {})} {...(markerEnd ? { markerEnd } : {})} interactionWidth={22} />
      {label ? (
        <EdgeLabelRenderer>
          <div
            data-testid={`edge-label-${id}`}
            style={{ transform: `translate(-50%, -50%) translate(${pos.x}px, ${pos.y}px)`, ...(color ? { color } : {}) }}
            className={cn(
              'nodrag nopan pointer-events-auto absolute max-w-48 truncate rounded-xs border border-line bg-bg px-1.5 py-px font-mono text-xs leading-4 text-muted',
              selected && 'border-honey shadow-ring-honey',
            )}
            title={typeof label === 'string' ? label : undefined}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
});

export const edgeTypes = { [HIVE_EDGE]: FlowEdge };
export const defaultEdgeOptions = { type: HIVE_EDGE };
