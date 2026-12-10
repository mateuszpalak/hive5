import { useCallback, type Dispatch, type SetStateAction } from 'react';
import type { Connection, useReactFlow } from '@xyflow/react';
import type { JsonObject, WorkflowNodeKind } from '@hive/contracts';
import { defaultNode, newEdgeId, newNodeId, nextPosition, nodeSubtitle, restyleEdge, type HiveFlowEdge, type HiveFlowNode } from '../graph-utils';
import type { Selection } from './editor-data';

interface GraphEditsInput {
  nodes: HiveFlowNode[];
  setNodes: Dispatch<SetStateAction<HiveFlowNode[]>>;
  setEdges: Dispatch<SetStateAction<HiveFlowEdge[]>>;
  names: Map<string, string>;
  selection: Selection;
  setSelection: (s: Selection) => void;
  flow: ReturnType<typeof useReactFlow>;
}

export function useGraphConnect({ nodes, setEdges }: Pick<GraphEditsInput, 'nodes' | 'setEdges'>) {
  const kindOf = useCallback((id: string) => nodes.find((n) => n.id === id)?.data.kind, [nodes]);

  const onConnect = useCallback(
    (c: Connection) => {
      if (!c.source || !c.target || c.source === c.target) return;
      setEdges((eds) => {
        if (eds.some((e) => e.source === c.source && e.target === c.target)) return eds;
        const sourceKind = kindOf(c.source);
        const siblings = eds.filter((e) => e.source === c.source);
        let condition: string | undefined;
        if (sourceKind === 'approval') condition = siblings.length ? 'reject' : 'approve';
        if (sourceKind === 'condition') condition = siblings.some((s) => s.data?.condition === 'true') ? 'false' : 'true';
        const edge: HiveFlowEdge = {
          id: newEdgeId(
            c.source,
            c.target,
            eds.map((e) => e.id),
          ),
          source: c.source,
          target: c.target,
          data: condition ? { condition } : {},
        };
        return [...eds, restyleEdge(edge, sourceKind)];
      });
    },
    [setEdges, kindOf],
  );
  return { kindOf, onConnect };
}

export function useGraphEdits(input: GraphEditsInput) {
  const { nodes, setNodes, setEdges, names, selection, setSelection, flow } = input;
  const { kindOf, onConnect } = useGraphConnect(input);

  const addNode = (kind: WorkflowNodeKind) => {
    const anchor = selection?.type === 'node' ? nodes.find((n) => n.id === selection.id) : undefined;
    const id = newNodeId(
      kind,
      nodes.map((n) => n.id),
    );
    const pos = anchor
      ? nextPosition(nodes, anchor.position)
      : (() => {
          const vp = flow.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
          return nodes.length ? nextPosition(nodes) : { x: vp.x - 120, y: vp.y - 30 };
        })();
    const wn = defaultNode(kind, id, pos);
    const node: HiveFlowNode = { id, type: 'hive', position: pos, data: { kind, label: wn.label, config: wn.config, subtitle: nodeSubtitle(wn, { agents: names }) } };
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), { ...node, selected: true }]);
    if (anchor && anchor.data.kind !== 'end') onConnect({ source: anchor.id, target: id, sourceHandle: null, targetHandle: null });
    setSelection({ type: 'node', id });
  };

  const updateNode = (id: string, patch: { label?: string; config?: JsonObject }) => {
    setNodes((ns) =>
      ns.map((n) =>
        n.id === id
          ? {
              ...n,
              data: {
                ...n.data,
                ...(patch.label !== undefined ? { label: patch.label } : {}),
                ...(patch.config ? { config: patch.config, subtitle: nodeSubtitle({ kind: n.data.kind, config: patch.config }, { agents: names }) } : {}),
              },
            }
          : n,
      ),
    );
  };

  const updateEdge = (id: string, patch: { condition?: string; customLabel?: string }) => {
    setEdges((eds) =>
      eds.map((e) => {
        if (e.id !== id) return e;
        const data = { ...e.data };
        if (patch.condition !== undefined) {
          if (patch.condition) data.condition = patch.condition;
          else delete data.condition;
        }
        if (patch.customLabel !== undefined) {
          if (patch.customLabel) data.customLabel = patch.customLabel;
          else delete data.customLabel;
        }
        return restyleEdge({ ...e, data }, kindOf(e.source));
      }),
    );
  };

  const removeSelection = () => {
    if (!selection) return;
    if (selection.type === 'node') {
      setNodes((ns) => ns.filter((n) => n.id !== selection.id));
      setEdges((eds) => eds.filter((e) => e.source !== selection.id && e.target !== selection.id));
    } else setEdges((eds) => eds.filter((e) => e.id !== selection.id));
    setSelection(null);
  };

  const focusNode = (nodeId: string) => {
    const n = nodes.find((x) => x.id === nodeId);
    if (!n) return;
    setSelection({ type: 'node', id: nodeId });
    setNodes((ns) => ns.map((x) => (x.selected === (x.id === nodeId) ? x : { ...x, selected: x.id === nodeId })));
    void flow.setCenter(n.position.x + 120, n.position.y + 30, { zoom: 1, duration: 300 });
  };

  return { kindOf, onConnect, addNode, updateNode, updateEdge, removeSelection, focusNode };
}
