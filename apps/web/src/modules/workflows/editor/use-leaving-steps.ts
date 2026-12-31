import { useLayoutEffect, useRef, type RefObject } from 'react';
import { useReactFlow } from '@xyflow/react';
import { useReducedMotion } from 'motion/react';
import { fadeAway, isInside } from '@/ui';
import type { HiveFlowNode } from '../graph-utils';

const MOST_LEAVING = 4;

export function useLeavingSteps(canvas: RefObject<HTMLElement | null>, nodes: HiveFlowNode[]): void {
  const flow = useReactFlow();
  const reduced = useReducedMotion();
  const previous = useRef(new Map<string, { node: HiveFlowNode; el: HTMLElement | null }>());
  useLayoutEffect(() => {
    const root = canvas.current;
    if (!root) return;
    const before = previous.current;
    previous.current = new Map(nodes.map((node) => [node.id, { node, el: root.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(node.id)}"]`) }]));
    const gone = [...before.values()].filter(({ node }) => !previous.current.has(node.id));
    if (reduced || gone.length > MOST_LEAVING) return;
    const zoom = flow.getZoom();
    for (const { node, el } of gone) {
      const step = el?.firstElementChild;
      if (!(step instanceof HTMLElement) || !node.measured?.width || !node.measured.height) continue;
      const { x, y } = flow.flowToScreenPosition(node.position);
      const box = { left: x, top: y, width: node.measured.width, height: node.measured.height };
      const frame = document.createElement('div');
      frame.append(step.cloneNode(true));
      frame.style.zoom = String(zoom);
      if (isInside({ ...box, width: box.width * zoom, height: box.height * zoom }, root.getBoundingClientRect())) fadeAway(frame, { ...box, left: x / zoom, top: y / zoom });
    }
  }, [canvas, nodes, flow, reduced]);
}
