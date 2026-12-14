import { useEffect, useRef } from 'react';
import { Background, BackgroundVariant, ReactFlow, useReactFlow, useViewportStore, type OnNodesChange } from '@xyflow/react';
import { defaultEdgeOptions, edgeTypes } from '../FlowEdge';
import { nodeTypes } from '../FlowNode';
import type { HiveFlowEdge, HiveFlowNode } from '../graph-utils';
import { GraphControls, GRAPH_MIN_ZOOM, useFitGraph } from '../graph-view';
import { Legend } from './run-header';

export const READABLE_ZOOM = 0.9;

function ReadableFit({ focus }: { focus: string | null }) {
  const flow = useReactFlow<HiveFlowNode>();
  const fit = useFitGraph({ minimap: false, controlButtons: 3 });
  const width = useViewportStore((s) => s.width);
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !width) return;
    const id = requestAnimationFrame(() => {
      const nodes = flow.getNodes();
      if (!nodes.length || !nodes.every((n) => n.measured?.width)) return;
      done.current = true;
      void fit().then(() => {
        if (flow.getZoom() >= READABLE_ZOOM) return;
        const target = nodes.find((n) => n.id === focus) ?? nodes.find((n) => n.data.kind === 'start') ?? nodes[0]!;
        const w = target.measured?.width ?? 240;
        const h = target.measured?.height ?? 80;
        void flow.setCenter(target.position.x + w / 2, target.position.y + h / 2, { zoom: READABLE_ZOOM });
      });
    });
    return () => cancelAnimationFrame(id);
  });
  return null;
}

function RunGraphControls() {
  const fit = useFitGraph({ minimap: false, controlButtons: 3 });
  return <GraphControls fit={() => void fit({ duration: 300 })} />;
}

interface RunGraphProps {
  nodes: HiveFlowNode[];
  edges: HiveFlowEdge[];
  onNodesChange: OnNodesChange<HiveFlowNode>;
  selected: string | null;
  onSelect: (id: string | null) => void;
}

export function RunGraph({ nodes, edges, onNodesChange, selected, onSelect }: RunGraphProps) {
  return (
    <div className="relative flex min-h-[300px] flex-1 flex-col">
      <div className="relative min-h-0 flex-1">
        <ReactFlow<HiveFlowNode>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          defaultEdgeOptions={defaultEdgeOptions}
          onNodesChange={onNodesChange}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable
          onNodeClick={(_, n) => onSelect(n.id)}
          onPaneClick={() => onSelect(null)}
          minZoom={GRAPH_MIN_ZOOM}
          deleteKeyCode={null}
          proOptions={{ hideAttribution: true }}
          className="bg-bg"
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="var(--color-line-strong)" />
          <RunGraphControls />
          <ReadableFit focus={selected} />
        </ReactFlow>
      </div>
      <Legend />
    </div>
  );
}
