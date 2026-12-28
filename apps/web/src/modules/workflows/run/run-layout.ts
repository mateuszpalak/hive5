import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from '@hive/contracts';
import { edgeLabel, RUN_NODE_SIZE as RUN_NODE } from '../graph-utils';
const COLUMN_GAP = 48;
const EDGE_GAP = 28;
const LABELLED_EDGE_GAP = 56;

function reaches(out: ReadonlyMap<string, WorkflowEdge[]>, from: string, to: string): boolean {
  const seen = new Set([from]);
  for (const id of seen) for (const e of out.get(id) ?? []) seen.add(e.target);
  return seen.has(to);
}

function forwardEdges(graph: WorkflowGraph): WorkflowEdge[] {
  const out = new Map<string, WorkflowEdge[]>();
  for (const e of graph.edges) out.set(e.source, [...(out.get(e.source) ?? []), e]);
  const roots = [...graph.nodes].sort((a, b) => Number(b.kind === 'start') - Number(a.kind === 'start') || a.position.y - b.position.y || a.position.x - b.position.x);
  const state = new Map<string, 'open' | 'done'>();
  const drawnY = new Map(graph.nodes.map((n) => [n.id, n.position.y]));
  const drawnUpwards = (e: WorkflowEdge) => (drawnY.get(e.target) ?? 0) < (drawnY.get(e.source) ?? 0);
  const back = new Set(graph.edges.filter((e) => drawnUpwards(e) && reaches(out, e.target, e.source)).map((e) => e.id));
  const visit = (id: string) => {
    state.set(id, 'open');
    for (const e of out.get(id) ?? []) {
      if (back.has(e.id)) continue;
      const s = state.get(e.target);
      if (s === 'open') back.add(e.id);
      else if (!s) visit(e.target);
    }
    state.set(id, 'done');
  };
  for (const n of roots) if (!state.has(n.id)) visit(n.id);
  return graph.edges.filter((e) => !back.has(e.id));
}

function layers(graph: WorkflowGraph, edges: WorkflowEdge[]): Map<string, number> {
  const layer = new Map(graph.nodes.map((n) => [n.id, 0]));
  for (let pass = 0; pass < graph.nodes.length; pass++) {
    let changed = false;
    for (const e of edges) {
      const next = (layer.get(e.source) ?? 0) + 1;
      if (layer.has(e.target) && next > layer.get(e.target)!) {
        layer.set(e.target, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return layer;
}

export function runColumnLayout(graph: WorkflowGraph): WorkflowGraph {
  const edges = forwardEdges(graph);
  const layer = layers(graph, edges);
  const kinds = new Map(graph.nodes.map((n) => [n.id, n.kind]));
  const depth = Math.max(0, ...layer.values());
  const rows: WorkflowNode[][] = Array.from({ length: depth + 1 }, () => []);
  for (const n of graph.nodes) rows[layer.get(n.id) ?? 0]!.push(n);
  const labelled = new Set(edges.filter((e) => edgeLabel(e, kinds.get(e.source))).map((e) => layer.get(e.target)));
  const position = new Map<string, { x: number; y: number }>();
  let y = 0;
  rows.forEach((row, i) => {
    if (i > 0) y += RUN_NODE.h + (labelled.has(i) ? LABELLED_EDGE_GAP : EDGE_GAP);
    const ordered = [...row].sort((a, b) => a.position.x - b.position.x);
    ordered.forEach((n, j) => position.set(n.id, { x: (j - (ordered.length - 1) / 2) * (RUN_NODE.w + COLUMN_GAP) - RUN_NODE.w / 2, y }));
  });
  return { ...graph, nodes: graph.nodes.map((n) => ({ ...n, position: position.get(n.id) ?? n.position })) };
}
