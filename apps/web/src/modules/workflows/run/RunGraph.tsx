import { useCallback, useEffect, useRef, useState } from 'react';
import { Background, BackgroundVariant, ReactFlow, useReactFlow, useViewportStore, type OnNodesChange } from '@xyflow/react';
import { defaultEdgeOptions, edgeTypes } from '../FlowEdge';
import { nodeTypes } from '../FlowNode';
import type { HiveFlowEdge, HiveFlowNode, Rect } from '../graph-utils';
import { GraphEntranceContext, useOpeningDelays } from '../graph-entrance';
import { GraphControls, GRAPH_MIN_ZOOM, useKeepInView } from '../graph-view';
import { readableViewport } from './run-viewport';

interface RunGraphProps {
  nodes: HiveFlowNode[];
  edges: HiveFlowEdge[];
  bounds: Rect;
  onNodesChange: OnNodesChange<HiveFlowNode>;
  selected: string | null;
  onSelect: (id: string | null) => void;
}

function RunGraphControls({ bounds, focus, selected }: { bounds: Rect; focus: Rect | null; selected: string | null }) {
  const flow = useReactFlow<HiveFlowNode>();
  const width = useViewportStore((s) => s.width);
  const height = useViewportStore((s) => s.height);
  const opened = useRef(false);
  const fitAll = useCallback(
    () => void flow.setViewport(readableViewport({ bounds, size: { width, height }, focus: null, minZoom: GRAPH_MIN_ZOOM }), { duration: 300 }),
    [flow, bounds, width, height],
  );
  useEffect(() => {
    if (opened.current || !width || !height) return;
    opened.current = true;
    void flow.setViewport(readableViewport({ bounds, size: { width, height }, focus }));
  }, [flow, bounds, focus, width, height]);
  const moved = useRef(false);
  const [first] = useState(selected);
  if (selected !== first) moved.current = true;
  useKeepInView(moved.current ? selected : null, false);
  return <GraphControls fit={fitAll} />;
}

export function RunGraph({ nodes, edges, bounds, onNodesChange, selected, onSelect }: RunGraphProps) {
  const focused = nodes.find((n) => n.id === selected);
  const focus = focused ? { ...focused.position, w: 0, h: 0 } : null;
  const delays = useOpeningDelays(nodes);
  return (
    <div className="relative min-h-0 flex-1">
      <GraphEntranceContext.Provider value={delays}>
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
          elevateEdgesOnSelect={false}
          elevateNodesOnSelect={false}
          onNodeClick={(_, n) => onSelect(n.id)}
          onPaneClick={() => onSelect(null)}
          minZoom={GRAPH_MIN_ZOOM}
          deleteKeyCode={null}
          proOptions={{ hideAttribution: true }}
          className="bg-bg"
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="var(--color-line-strong)" />
          <RunGraphControls bounds={bounds} focus={focus} selected={selected} />
        </ReactFlow>
      </GraphEntranceContext.Provider>
    </div>
  );
}
