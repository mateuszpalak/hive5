import { useRef } from 'react';
import { Background, BackgroundVariant, ReactFlow, type Connection, type OnEdgesChange, type OnNodesChange } from '@xyflow/react';
import { defaultEdgeOptions, edgeTypes } from '../FlowEdge';
import { nodeTypes } from '../FlowNode';
import type { HiveFlowEdge, HiveFlowNode } from '../graph-utils';
import { GraphEntranceContext, useOpeningDelays } from '../graph-entrance';
import { useLeavingSteps } from './use-leaving-steps';
import { GraphControls, GraphMinimap, GRAPH_MIN_ZOOM, InitialFit, type useFitGraph } from '../graph-view';
import type { Selection } from './editor-data';

interface CanvasProps {
  nodes: HiveFlowNode[];
  edges: HiveFlowEdge[];
  onNodesChange: OnNodesChange<HiveFlowNode>;
  onEdgesChange: OnEdgesChange<HiveFlowEdge>;
  onConnect: (c: Connection) => void;
  selection: Selection;
  onSelect: (s: Selection) => void;
  fit: ReturnType<typeof useFitGraph>;
  minimapPref: boolean;
  minimapFits: boolean;
  onMinimapPref: (shown: boolean) => void;
}

export function EditorCanvas({ nodes, edges, onNodesChange, onEdgesChange, onConnect, selection, onSelect, fit, minimapPref, minimapFits, onMinimapPref }: CanvasProps) {
  const minimapShown = minimapPref && minimapFits;
  const delays = useOpeningDelays(nodes);
  const canvas = useRef<HTMLDivElement>(null);
  useLeavingSteps(canvas, nodes);
  return (
    <div ref={canvas} className="relative min-h-[420px] min-w-0 flex-1">
      <GraphEntranceContext.Provider value={delays}>
        <ReactFlow<HiveFlowNode, HiveFlowEdge>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          defaultEdgeOptions={defaultEdgeOptions}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeClick={(_, n) => onSelect({ type: 'node', id: n.id })}
          onEdgeClick={(_, e) => onSelect({ type: 'edge', id: e.id })}
          onPaneClick={() => onSelect(null)}
          onNodesDelete={(del) => del.some((d) => d.id === selection?.id) && onSelect(null)}
          minZoom={GRAPH_MIN_ZOOM}
          snapToGrid
          snapGrid={[10, 10]}
          deleteKeyCode={['Delete', 'Backspace']}
          proOptions={{ hideAttribution: true }}
          className="bg-bg"
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="var(--color-line-strong)" />
          <GraphControls fit={() => void fit({ duration: 300 })} minimap={minimapFits ? { shown: minimapPref, onToggle: () => onMinimapPref(!minimapPref) } : undefined} />
          {minimapShown && <GraphMinimap />}
          <InitialFit fit={fit} readable />
        </ReactFlow>
      </GraphEntranceContext.Provider>
    </div>
  );
}
