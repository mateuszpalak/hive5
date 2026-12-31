import { memo, useState } from 'react';
import { useReducedMotion } from 'motion/react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react';
import { cn } from '@/ui';
import { FlowingLights, TravellingBee } from './EdgeMotion';
import { useEdgeEntrance } from './graph-entrance';
import { HIVE_EDGE, labelPosition, loopBackPath, type HiveFlowEdge } from './graph-utils';

export const FlowEdge = memo(function FlowEdge({
  id,
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  label,
  style,
  markerEnd,
  data,
  selected,
}: EdgeProps<HiveFlowEdge>) {
  const loop = loopBackPath({ x: sourceX, y: sourceY }, { x: targetX, y: targetY });
  const [bezier] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  const path = data?.route?.path ?? loop?.path ?? bezier;
  const pos = data?.route?.label ?? loop?.label ?? labelPosition({ x: sourceX, y: sourceY }, { x: targetX, y: targetY }, data?.labelPlacement ?? { t: 0.5, shift: 0 });
  const color = typeof style?.stroke === 'string' ? style.stroke : undefined;
  const reduced = useReducedMotion();
  const { added, delay } = useEdgeEntrance(source, target);
  const [entrance] = useState({ animationDelay: `${delay}ms` });
  const taken = data?.taken ?? false;
  const [wasTaken, setWasTaken] = useState(taken);
  const [advancing, setAdvancing] = useState(false);
  if (taken !== wasTaken) {
    setWasTaken(taken);
    setAdvancing(taken && !reduced);
  }
  return (
    <g className={added ? undefined : 'wf-edge-enter'} style={entrance}>
      <BaseEdge id={id} path={path} {...(style ? { style } : {})} {...(markerEnd ? { markerEnd } : {})} interactionWidth={22} />
      {added && <path d={path} pathLength={1} className="wf-edge-draw" style={{ stroke: color }} aria-hidden />}
      {advancing && <path d={path} pathLength={1} className="wf-edge-advance" style={{ stroke: color }} aria-hidden />}
      {data?.flowing && !advancing && !reduced && <FlowingLights path={path} color={color ?? 'currentColor'} />}
      {advancing && <TravellingBee path={path} onLanded={() => setAdvancing(false)} />}
      {label ? (
        <EdgeLabelRenderer>
          <div
            data-testid={`edge-label-${id}`}
            style={{ ...entrance, transform: `translate(-50%, -50%) translate(${pos.x}px, ${pos.y}px)`, ...(color ? { color } : {}) }}
            className={cn(
              !added && 'wf-edge-enter',
              'nodrag nopan pointer-events-auto absolute max-w-48 truncate rounded-xs border border-line bg-bg px-1.5 py-px font-mono text-xs leading-4 text-muted',
              selected && 'border-honey shadow-ring-honey',
            )}
            title={typeof label === 'string' ? label : undefined}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </g>
  );
});

export const edgeTypes = { [HIVE_EDGE]: FlowEdge };
export const defaultEdgeOptions = { type: HIVE_EDGE };
