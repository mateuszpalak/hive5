import { MarkerType, type Edge, type Node } from '@xyflow/react';
import { canonicalJson, parseRunnerHold, type JsonObject, type WorkflowEdge, type WorkflowGraph, type WorkflowNode, type WorkflowNodeKind, type WorkflowStepStatus } from '@hive/contracts';
import { EDGE_COLORS, NODE_KIND_META } from './meta';
import { workflowsMessages } from './messages';
import type { EdgeStateMap, GraphIssue, RunStep } from './types';

const { t: tr } = workflowsMessages;

export type FlowNodeData = {
  kind: WorkflowNodeKind;
  label: string;
  config: JsonObject;
  status?: WorkflowStepStatus;
  attempt?: number;
  deviceHold?: 'waiting' | 'blocked';
  subtitle?: string;
  issues?: { level: 'error' | 'warning'; message: string }[];
  gateChanged?: boolean;
  waitingForYou?: boolean;
};

export type HiveFlowNode = Node<FlowNodeData, 'hive'>;
export type HiveFlowEdge = Edge<{ condition?: string; customLabel?: string; labelPlacement?: LabelPlacement; route?: EdgeRoute; taken?: boolean; flowing?: boolean }>;

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export const HIVE_EDGE = 'hive';
const ARROW_PX = 20;
const STEP_BELOW_PX = 130;
const STEP_ASIDE_PX = 280;
const STEP_ROOM_PX = 90;

export function nodeSubtitle(node: Pick<WorkflowNode, 'kind' | 'config'>, names: { agents?: Map<string, string> } = {}): string {
  const c = node.config;
  switch (node.kind) {
    case 'agent': {
      const remote = str(c['remoteAgent']) || str(c['remoteAgentId']);
      if (remote) return `${names.agents?.get(`a2a:${remote}`) ?? remote} · A2A`;
      const id = str(c['agentId']);
      const slug = str(c['agentSlug']);
      return names.agents?.get(id) ?? names.agents?.get(slug) ?? (slug || (id ? 'agent' : tr('subtitle.pickAgent')));
    }
    case 'approval': {
      const a = c['approvers'];
      if (a === 'project_admins' || a === 'org_admins') return tr('subtitle.admins');
      if (a === 'starter' || a === undefined) return tr('subtitle.starter');
      if (Array.isArray(a)) return tr('subtitle.approvers', { count: a.length });
      return tr('subtitle.approversAny');
    }
    case 'condition':
      return str(c['expression']) || tr('subtitle.noExpression');
    case 'action':
      return str(c['action']) || tr('subtitle.pickAction');
    case 'human_task':
      return str(c['title']) || tr('subtitle.task');
    case 'decision': {
      const id = str(c['agentId']);
      const slug = str(c['agentSlug']);
      const agent = names.agents?.get(id) ?? names.agents?.get(slug) ?? slug;
      return agent ? tr('subtitle.decisionAgent', { agent }) : tr('subtitle.decisionPrevAgent');
    }
    case 'end':
      return c['outcome'] === 'failed' ? tr('subtitle.endsWithError') : '';
    default:
      return '';
  }
}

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

export type EdgeKind = 'approve' | 'reject' | 'true' | 'false' | 'else' | 'always' | 'expression' | 'option';

export function edgeKind(edge: Pick<WorkflowEdge, 'condition'>, sourceKind: WorkflowNodeKind | undefined): EdgeKind {
  if (sourceKind === 'decision') return 'option';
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

const LEGACY_EDGE_LABELS: Readonly<Record<string, EdgeLabelKey>> = {
  approve: 'edge.acceptance',
  approved: 'edge.approved',
  reject: 'edge.rejected',
  rejected: 'edge.rejected',
  'request changes': 'edge.changes',
  'changes requested': 'edge.changes',
  passed: 'edge.passed',
  pass: 'edge.passed',
  failed: 'edge.notPassed',
  fail: 'edge.notPassed',
  yes: 'edge.yes',
  no: 'edge.no',
  tak: 'edge.yes',
  nie: 'edge.no',
};
type EdgeLabelKey = 'edge.acceptance' | 'edge.approved' | 'edge.rejected' | 'edge.changes' | 'edge.passed' | 'edge.notPassed' | 'edge.yes' | 'edge.no';

export function edgeLabel(edge: WorkflowEdge, sourceKind: WorkflowNodeKind | undefined): string | undefined {
  if (edge.label) {
    const legacy = LEGACY_EDGE_LABELS[edge.label.trim().toLowerCase()];
    return legacy ? tr(legacy) : edge.label;
  }
  switch (edgeKind(edge, sourceKind)) {
    case 'approve':
      return sourceKind === 'approval' ? tr('edge.approved') : undefined;
    case 'reject':
      return tr('edge.rejected');
    case 'true':
      return tr('edge.yes');
    case 'false':
      return tr('edge.no');
    case 'else':
      return tr('edge.else');
    case 'expression':
      return edge.condition && edge.condition.length > 28 ? `${edge.condition.slice(0, 26)}…` : edge.condition;
    case 'option':
      return tr('edge.option');
    default:
      return undefined;
  }
}

export interface FlowOptions {
  steps?: Record<string, RunStep>;
  edgeStates?: EdgeStateMap;
  issues?: GraphIssue[];
  agentNames?: Map<string, string>;
  routes?: Readonly<Record<string, EdgeRoute>>;
  routeLabels?: readonly Rect[];
}

export function deviceHoldOf(step: Pick<RunStep, 'status' | 'output'> | undefined): { deviceHold?: 'waiting' | 'blocked' } {
  const hold = step?.status === 'blocked' ? parseRunnerHold(step.output?.['runnerHold']) : null;
  return hold ? { deviceHold: hold.state } : {};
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
        ...deviceHoldOf(step),
        ...(issues.length ? { issues } : {}),
      },
    };
  });
  const placements = layoutEdgeLabels(graph, { withStatus: !!opts.steps, routed: opts.routes, taken: opts.routeLabels });
  const edges: HiveFlowEdge[] = graph.edges.map((e) => {
    const sourceKind = kinds.get(e.source);
    const kind = edgeKind(e, sourceKind);
    const label = edgeLabel(e, sourceKind);
    const state = opts.edgeStates?.[e.id];
    const visual = opts.steps ? runEdgeVisual(e, kind, state, opts.steps[e.target]?.status, opts.steps[e.source]?.status) : editorEdgeVisual(kind);
    const placement = placements[e.id];
    const route = opts.routes?.[e.id];
    return {
      id: e.id,
      type: HIVE_EDGE,
      source: e.source,
      target: e.target,
      ...(label ? { label } : {}),
      data: {
        ...(e.condition ? { condition: e.condition } : {}),
        ...(e.label ? { customLabel: e.label } : {}),
        ...(placement ? { labelPlacement: placement } : {}),
        ...(route ? { route } : {}),
        ...(state === 'taken' ? { taken: true } : {}),
        ...(state === 'taken' && opts.steps?.[e.target]?.status === 'running' ? { flowing: true } : {}),
      },
      ...visual,
    };
  });
  return { nodes, edges };
}

function editorEdgeVisual(kind: EdgeKind): Pick<HiveFlowEdge, 'style' | 'animated' | 'markerEnd' | 'labelStyle'> {
  const color = kind === 'reject' || kind === 'false' ? EDGE_COLORS.reject : EDGE_COLORS.idle;
  return {
    style: { stroke: color, strokeWidth: 1.6, ...(kind === 'reject' ? { strokeDasharray: '6 4' } : {}) },
    markerEnd: { type: MarkerType.ArrowClosed, color, markerUnits: 'userSpaceOnUse', width: ARROW_PX, height: ARROW_PX },
    animated: false,
  };
}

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
    markerEnd: { type: MarkerType.ArrowClosed, color, markerUnits: 'userSpaceOnUse', width: ARROW_PX, height: ARROW_PX },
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

export function defaultNode(kind: WorkflowNodeKind, id: string, position: { x: number; y: number }): WorkflowNode {
  const configs: Record<WorkflowNodeKind, JsonObject> = {
    start: {},
    end: {},
    agent: { agentSlug: '', instruction: '' },
    approval: { approvers: 'starter', criteria: '', requiredArtifacts: [], onReject: 'route' },
    condition: { expression: '' },
    action: { action: '', params: {} },
    human_task: { title: '', instruction: '', assignee: 'starter' },
    decision: { question: '' },
  };
  return { id, kind, label: NODE_KIND_META[kind].label, position, config: configs[kind] };
}

export function nextPosition(nodes: { position: { x: number; y: number } }[], anchor?: { x: number; y: number }): { x: number; y: number } {
  if (anchor) {
    const y = anchor.y + STEP_BELOW_PX;
    const free = (x: number) => nodes.every((n) => Math.abs(n.position.x - x) >= STEP_ASIDE_PX || Math.abs(n.position.y - y) >= STEP_ROOM_PX);
    const sides = [0, ...nodes.flatMap((_, i) => [i + 1, -(i + 1)])];
    return { x: sides.map((side) => anchor.x + side * STEP_ASIDE_PX).find(free) ?? anchor.x, y };
  }
  if (nodes.length === 0) return { x: 0, y: 0 };
  const maxY = Math.max(...nodes.map((n) => n.position.y));
  const xs = nodes.filter((n) => n.position.y === maxY).map((n) => n.position.x);
  return { x: xs[0] ?? 0, y: maxY + 130 };
}

export function graphSignature(graph: WorkflowGraph): string {
  return canonicalJson(graph);
}

export function savedGraphSignature(graph: WorkflowGraph): string {
  const flow = graphToFlow(graph);
  return graphSignature(flowToGraph(flow.nodes, flow.edges));
}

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
    edges: graph.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      ...(e.condition !== undefined ? { condition: e.condition } : {}),
      ...(e.label !== undefined ? { label: e.label } : {}),
    })),
  };
}

export const DECISION_KEYS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
export function decisionOptions(graph: WorkflowGraph, nodeId: string): { key: (typeof DECISION_KEYS)[number]; label: string; edgeId: string; target: string }[] {
  const labels = new Map(graph.nodes.map((n) => [n.id, n.label || n.id]));
  return graph.edges
    .filter((e) => e.source === nodeId && labels.has(e.target))
    .slice(0, DECISION_KEYS.length)
    .map((e, i) => ({ key: DECISION_KEYS[i]!, label: (e.label?.trim() || labels.get(e.target) || e.target).slice(0, 120), edgeId: e.id, target: e.target }));
}

export function lockedApprovalIds(saved: WorkflowGraph, isAdmin: boolean): Set<string> {
  if (isAdmin) return new Set();
  return new Set(saved.nodes.filter((n) => n.kind === 'approval').map((n) => n.id));
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface EdgeRoute {
  path: string;
  label: Point;
}

export interface LabelPlacement {
  t: number;
  shift: number;
}

export const RUN_NODE_SIZE = { w: 300, h: 52 } as const;

export function nodeSize(kind: WorkflowNodeKind, withStatus: boolean): { w: number; h: number } {
  if (withStatus) return RUN_NODE_SIZE;
  return kind === 'start' || kind === 'end' ? { w: 176, h: 44 } : { w: 240, h: 62 };
}

export function labelSize(text: string): { w: number; h: number } {
  return { w: Math.round(text.length * 6.4 + 14), h: 20 };
}

export function bezierPoint(source: Point, target: Point, t: number, curvature = 0.25): Point {
  const offset = (distance: number) => (distance >= 0 ? 0.5 * distance : curvature * 25 * Math.sqrt(-distance));
  const c1 = { x: source.x, y: source.y + offset(target.y - source.y) };
  const c2 = { x: target.x, y: target.y - offset(target.y - source.y) };
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return { x: a * source.x + b * c1.x + c * c2.x + d * target.x, y: a * source.y + b * c1.y + c * c2.y + d * target.y };
}

function normalAt(source: Point, target: Point, t: number): Point {
  const p1 = bezierPoint(source, target, Math.max(0, t - 0.01));
  const p2 = bezierPoint(source, target, Math.min(1, t + 0.01));
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: -dy / len, y: dx / len };
}

export function labelPosition(source: Point, target: Point, placement: LabelPlacement): Point {
  const p = bezierPoint(source, target, placement.t);
  if (!placement.shift) return p;
  const n = normalAt(source, target, placement.t);
  return { x: p.x + n.x * placement.shift, y: p.y + n.y * placement.shift };
}

export function loopBackPath(source: Point, target: Point): { path: string; label: Point } | null {
  if (target.y >= source.y - 10) return null;
  const side = Math.max(source.x, target.x) + 190;
  const down = source.y + 36;
  const up = target.y - 36;
  const path = [`M ${source.x},${source.y}`, `C ${source.x},${down} ${side},${down} ${side},${source.y}`, `L ${side},${target.y}`, `C ${side},${up} ${target.x},${up} ${target.x},${target.y}`].join(
    ' ',
  );
  return { path, label: { x: side, y: (source.y + target.y) / 2 } };
}

export function rectsOverlap(a: Rect, b: Rect, pad = 0): boolean {
  return a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
}

const T_CANDIDATES = [0.5, 0.38, 0.62, 0.28, 0.72, 0.2, 0.8];
const SHIFT_CANDIDATES = [0, 16, -16, 30, -30];

interface LabelLayoutOptions {
  withStatus?: boolean;
  label?: (edge: WorkflowEdge) => string | undefined;
  routed?: Readonly<Record<string, EdgeRoute>> | undefined;
  taken?: readonly Rect[] | undefined;
}

export function layoutEdgeLabels(graph: WorkflowGraph, opts: LabelLayoutOptions = {}): Record<string, LabelPlacement> {
  const withStatus = opts.withStatus ?? false;
  const kinds = new Map(graph.nodes.map((n) => [n.id, n.kind]));
  const boxes = new Map(graph.nodes.map((n) => [n.id, { x: n.position.x, y: n.position.y, ...nodeSize(n.kind, withStatus) }]));
  const nodeRects: Rect[] = [...boxes.values()].map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h }));
  const placed: Rect[] = [...(opts.taken ?? [])];
  const out: Record<string, LabelPlacement> = {};
  for (const edge of graph.edges) {
    if (opts.routed?.[edge.id]) continue;
    const text = opts.label ? opts.label(edge) : edgeLabel(edge, kinds.get(edge.source));
    const s = boxes.get(edge.source);
    const tg = boxes.get(edge.target);
    if (!text || !s || !tg) continue;
    const source = { x: s.x + s.w / 2, y: s.y + s.h };
    const target = { x: tg.x + tg.w / 2, y: tg.y };
    const size = labelSize(text);
    const rectAt = (pl: LabelPlacement): Rect => {
      const p = labelPosition(source, target, pl);
      return { x: p.x - size.w / 2, y: p.y - size.h / 2, w: size.w, h: size.h };
    };
    let best: { placement: LabelPlacement; rect: Rect; score: number } | null = null;
    for (const shift of SHIFT_CANDIDATES) {
      for (const t of T_CANDIDATES) {
        const placement = { t, shift };
        const rect = rectAt(placement);
        const score = nodeRects.filter((r) => rectsOverlap(rect, r, 4)).length * 10 + placed.filter((r) => rectsOverlap(rect, r, 2)).length;
        if (!best || score < best.score) best = { placement, rect, score };
        if (score === 0) break;
      }
      if (best?.score === 0) break;
    }
    out[edge.id] = best!.placement;
    placed.push(best!.rect);
  }
  return out;
}
