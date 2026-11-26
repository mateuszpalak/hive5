import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react';
import { cn } from '@/ui';
import { HIVE_EDGE, labelPosition, loopBackPath, type HiveFlowEdge } from './graph-utils';

/**
 * Bezier edge whose label sits at a pre-computed spot on the curve (`data.labelPlacement`, see
 * layoutEdgeLabels) — so labels of sibling edges and labels near nodes do not overlap.
 */
export const FlowEdge = memo(function FlowEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, label, style, markerEnd, data, selected }: EdgeProps<HiveFlowEdge>) {
  const loop = loopBackPath({ x: sourceX, y: sourceY }, { x: targetX, y: targetY });
  const [bezier] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  const path = loop?.path ?? bezier;
  const pos = loop?.label ?? labelPosition({ x: sourceX, y: sourceY }, { x: targetX, y: targetY }, data?.labelPlacement ?? { t: 0.5, shift: 0 });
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
              'nodrag nopan pointer-events-auto absolute max-w-48 truncate rounded-md bg-surface/95 px-1.5 py-0.5 text-[11px] leading-4 font-medium shadow-sm ring-1 ring-border',
              selected && 'ring-2 ring-accent',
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
