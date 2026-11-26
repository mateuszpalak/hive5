import { MarkerType, type Edge, type Node } from '@xyflow/react';
import type { JsonObject, WorkflowEdge, WorkflowGraph, WorkflowNode, WorkflowNodeKind, WorkflowStepStatus } from '@hive/contracts';
import { EDGE_COLORS, NODE_KIND_META } from './meta';
import type { EdgeStateMap, GraphIssue, RunStep } from './types';

/** Data carried by React Flow nodes in the editor and the live run diagram. */
export type FlowNodeData = {
  kind: WorkflowNodeKind;
  label: string;
  config: JsonObject;
  /** run view only */
  status?: WorkflowStepStatus;
  attempt?: number;
  /** short secondary line (agent name, action, approvers …) */
  subtitle?: string;
  issues?: { level: 'error' | 'warning'; message: string }[];
};

export type HiveFlowNode = Node<FlowNodeData, 'hive'>;
export type HiveFlowEdge = Edge<{ condition?: string; customLabel?: string }>;

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** One-line summary of a node's configuration. */
export function nodeSubtitle(node: Pick<WorkflowNode, 'kind' | 'config'>, names: { agents?: Map<string, string> } = {}): string {
  const c = node.config;
  switch (node.kind) {
    case 'agent': {
      const id = str(c['agentId']);
      const slug = str(c['agentSlug']);
      return names.agents?.get(id) ?? names.agents?.get(slug) ?? (slug || (id ? 'agent' : 'wybierz agenta'));
    }
    case 'approval': {
      const a = c['approvers'];
      if (a === 'project_admins' || a === 'org_admins') return 'Administratorzy';
      if (a === 'starter' || a === undefined) return 'Osoba uruchamiająca';
      if (Array.isArray(a)) return `${a.length} os. zatwierdzających`;
      return 'Zatwierdzający';
    }
    case 'condition':
      return str(c['expression']) || 'brak wyrażenia';
    case 'action':
      return str(c['action']) || 'wybierz akcję';
    case 'human_task':
      return str(c['title']) || 'zadanie';
    case 'end':
      return c['outcome'] === 'failed' ? 'kończy błędem' : '';
    default:
      return '';
  }
}

/** Latest attempt of every node. */
export function latestSteps(steps: RunStep[]): Record<string, RunStep> {
  const out: Record<string, RunStep> = {};
  for (const s of steps) {
    const prev = out[s.nodeId];
    if (!prev || prev.attempt < s.attempt) out[s.nodeId] = s;
  }
  return out;
}

const APPROVE = new Set(['approve', 'approved', 'zatwierdzono', 'tak', 'yes']);
const REJECT = new Set(['reject', 'rejected', 'odrzucono', 'nie', 'no']);

export type EdgeKind = 'approve' | 'reject' | 'true' | 'false' | 'else' | 'always' | 'expression';

/** Mirror of the server's edge shorthand classification (graph.ts → classifyEdge). */
export function edgeKind(edge: Pick<WorkflowEdge, 'condition'>, sourceKind: WorkflowNodeKind | undefined): EdgeKind {
  const raw = (edge.condition ?? '').trim().toLowerCase();
  if (!raw) return sourceKind === 'approval' ? 'approve' : 'always';
  if (['else', 'inaczej', 'default'].includes(raw)) return 'else';
  if (sourceKind === 'approval') {
    if (APPROVE.has(raw)) return 'approve';
    if (REJECT.has(raw)) return 'reject';
  }
  if (sourceKind === 'condition') {
    if (['true', 'tak', 'yes', 'prawda'].includes(raw)) return 'true';
    if (['false', 'nie', 'no', 'fałsz'].includes(raw)) return 'false';
  }
  return 'expression';
}

export function edgeLabel(edge: WorkflowEdge, sourceKind: WorkflowNodeKind | undefined): string | undefined {
  if (edge.label) return edge.label;
  switch (edgeKind(edge, sourceKind)) {
    case 'approve':
      return sourceKind === 'approval' ? 'Zatwierdzono' : undefined;
    case 'reject':
      return 'Odrzucono';
    case 'true':
      return 'Tak';
    case 'false':
      return 'Nie';
    case 'else':
      return 'Inaczej';
    case 'expression':
      return edge.condition && edge.condition.length > 28 ? `${edge.condition.slice(0, 26)}…` : edge.condition;
    default:
      return undefined;
  }
}

export interface FlowOptions {
  steps?: Record<string, RunStep>;
  edgeStates?: EdgeStateMap;
  issues?: GraphIssue[];
  agentNames?: Map<string, string>;
}

export function graphToFlow(graph: WorkflowGraph, opts: FlowOptions = {}): { nodes: HiveFlowNode[]; edges: HiveFlowEdge[] } {
  const kinds = new Map(graph.nodes.map((n) => [n.id, n.kind]));
  const nodes: HiveFlowNode[] = graph.nodes.map((n) => {
    const step = opts.steps?.[n.id];
    const issues = (opts.issues ?? []).filter((i) => i.nodeId === n.id).map((i) => ({ level: i.level, message: i.message }));
    return {
      id: n.id,
      type: 'hive',
      position: { ...n.position },
      data: {
        kind: n.kind,
        label: n.label,
        config: n.config,
        subtitle: nodeSubtitle(n, { ...(opts.agentNames ? { agents: opts.agentNames } : {}) }),
        ...(step ? { status: step.status, attempt: step.attempt } : opts.steps ? { status: 'pending' as const } : {}),
        ...(issues.length ? { issues } : {}),
      },
    };
  });
  // labelled siblings (Zatwierdzone / Do poprawy …) get separate step paths so labels never overlap
  const labelledIndex = new Map<string, number>();
  const edges: HiveFlowEdge[] = graph.edges.map((e) => {
    const sourceKind = kinds.get(e.source);
    const kind = edgeKind(e, sourceKind);
    const label = edgeLabel(e, sourceKind);
    const visual = opts.steps ? runEdgeVisual(e, kind, opts.edgeStates?.[e.id], opts.steps[e.target]?.status, opts.steps[e.source]?.status) : editorEdgeVisual(kind);
    const sibling = label ? (labelledIndex.get(e.source) ?? 0) : 0;
    if (label) labelledIndex.set(e.source, sibling + 1);
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      ...(label
        ? {
            label,
            labelBgPadding: [6, 3] as [number, number],
            labelBgBorderRadius: 4,
            labelBgStyle: { fill: 'var(--color-surface)', fillOpacity: 0.95 },
            ...(sibling > 0 ? { type: 'smoothstep', pathOptions: { offset: 24 + sibling * 28, borderRadius: 10 } } : {}),
          }
        : {}),
      data: { ...(e.condition ? { condition: e.condition } : {}), ...(e.label ? { customLabel: e.label } : {}) },
      ...visual,
    };
  });
  return { nodes, edges };
}

function editorEdgeVisual(kind: EdgeKind): Pick<HiveFlowEdge, 'style' | 'animated' | 'markerEnd' | 'labelStyle'> {
  const color = kind === 'reject' || kind === 'false' ? EDGE_COLORS.reject : EDGE_COLORS.idle;
  return {
    style: { stroke: color, strokeWidth: 1.6, ...(kind === 'reject' ? { strokeDasharray: '6 4' } : {}) },
    markerEnd: { type: MarkerType.ArrowClosed, color, width: 18, height: 18 },
    animated: false,
  };
}

/** Edge look in the live diagram: taken = green, active (target running) = animated blue, skipped = faint dashed. */
export function runEdgeVisual(
  _edge: WorkflowEdge,
  kind: EdgeKind,
  state: 'taken' | 'skipped' | undefined,
  targetStatus: WorkflowStepStatus | undefined,
  sourceStatus: WorkflowStepStatus | undefined,
): Pick<HiveFlowEdge, 'style' | 'animated' | 'markerEnd'> {
  let color: string = EDGE_COLORS.idle;
  let animated = false;
  let dash: string | undefined;
  let width = 1.6;
  if (state === 'taken' && (targetStatus === 'running' || targetStatus === 'blocked')) {
    color = EDGE_COLORS.active;
    animated = true;
    width = 2.4;
  } else if (state === 'taken') {
    color = kind === 'reject' ? EDGE_COLORS.reject : EDGE_COLORS.taken;
    width = 2.2;
  } else if (state === 'skipped') {
    color = EDGE_COLORS.skipped;
    dash = '4 4';
  } else if (sourceStatus === 'running') {
    color = EDGE_COLORS.active;
    dash = '6 4';
  }
  return {
    animated,
    style: { stroke: color, strokeWidth: width, ...(dash ? { strokeDasharray: dash } : {}) },
    markerEnd: { type: MarkerType.ArrowClosed, color, width: 18, height: 18 },
  };
}

export function flowToGraph(nodes: HiveFlowNode[], edges: HiveFlowEdge[]): WorkflowGraph {
  return {
    nodes: nodes.map((n) => ({
      id: n.id,
      kind: n.data.kind,
      label: n.data.label,
      position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
      config: n.data.config,
    })),
    edges: edges.map((e) => {
      const condition = e.data?.condition?.trim();
      const label = e.data?.customLabel?.trim();
      return { id: e.id, source: e.source, target: e.target, ...(condition ? { condition } : {}), ...(label ? { label } : {}) };
    }),
  };
}

/** Recompute an edge's displayed label + look after its condition changed (editor). */
export function restyleEdge(edge: HiveFlowEdge, sourceKind: WorkflowNodeKind | undefined): HiveFlowEdge {
  const we: WorkflowEdge = {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    ...(edge.data?.condition ? { condition: edge.data.condition } : {}),
    ...(edge.data?.customLabel ? { label: edge.data.customLabel } : {}),
  };
  const label = edgeLabel(we, sourceKind);
  const { label: _old, ...rest } = edge;
  return { ...rest, ...(label ? { label } : {}), ...editorEdgeVisual(edgeKind(we, sourceKind)) };
}

/** Unique, readable node id ("agent-2"). */
export function newNodeId(kind: WorkflowNodeKind, existing: Iterable<string>): string {
  const taken = new Set(existing);
  const base = kind.replace('_', '-');
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

export function newEdgeId(source: string, target: string, existing: Iterable<string>): string {
  const taken = new Set(existing);
  const base = `e-${source}-${target}`;
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

/** Default config + label for a freshly added node. */
export function defaultNode(kind: WorkflowNodeKind, id: string, position: { x: number; y: number }): WorkflowNode {
  const configs: Record<WorkflowNodeKind, JsonObject> = {
    start: {},
    end: {},
    agent: { agentSlug: '', instruction: '' },
    approval: { approvers: 'starter', criteria: '', requiredArtifacts: [], onReject: 'route' },
    condition: { expression: '' },
    action: { action: '', params: {} },
    human_task: { title: '', instruction: '', assignee: 'starter' },
  };
  return { id, kind, label: NODE_KIND_META[kind].label, position, config: configs[kind] };
}

/** Position for a new node: below the lowest node, aligned with the selected one when given. */
export function nextPosition(nodes: { position: { x: number; y: number } }[], anchor?: { x: number; y: number }): { x: number; y: number } {
  if (anchor) return { x: anchor.x, y: anchor.y + 130 };
  if (nodes.length === 0) return { x: 0, y: 0 };
  const maxY = Math.max(...nodes.map((n) => n.position.y));
  const xs = nodes.filter((n) => n.position.y === maxY).map((n) => n.position.x);
  return { x: xs[0] ?? 0, y: maxY + 130 };
}

/** Stable JSON for dirty checks. */
export function graphSignature(graph: WorkflowGraph): string {
  return JSON.stringify(graph);
}

/**
 * WorkflowGraph (definition) → catalog `workflow.json` (React Flow style: type/data), for
 * publishing to the org marketplace. Agent nodes reference agents by slug there.
 */
export function graphToWorkflowFile(graph: WorkflowGraph, agentSlugById: ReadonlyMap<string, string>): { schemaVersion: 1; nodes: unknown[]; edges: unknown[] } {
  return {
    schemaVersion: 1,
    nodes: graph.nodes.map((n) => {
      const config: Record<string, unknown> = { ...(n.config ?? {}) };
      if (n.kind === 'agent') {
        const id = typeof config['agentId'] === 'string' ? config['agentId'] : '';
        if (!config['agentSlug'] && id) config['agentSlug'] = agentSlugById.get(id) ?? '';
        delete config['agentId'];
      }
      return { id: n.id, type: n.kind, position: n.position ?? { x: 0, y: 0 }, data: { label: n.label || n.kind, ...config } };
    }),
    edges: graph.edges.map((e) => ({ id: e.id, source: e.source, target: e.target, ...(e.condition !== undefined ? { condition: e.condition } : {}), ...(e.label !== undefined ? { label: e.label } : {}) })),
  };
}
