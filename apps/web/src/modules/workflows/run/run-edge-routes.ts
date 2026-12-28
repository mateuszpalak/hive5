import type { WorkflowEdge, WorkflowGraph } from '@hive/contracts';
import { edgeLabel, labelSize, rectsOverlap, RUN_NODE_SIZE, type EdgeRoute, type Point, type Rect } from '../graph-utils';

const LANE_CLEARANCE = 14;
const UNLABELLED_HALF_WIDTH = 8;
const PORT_SPACING = 11;
const ROW_GAP_OFFSET = 14;
const CORNER_RADIUS = 10;
const LABEL_STEP = 26;

type Side = 'left' | 'right';

interface Detour {
  edge: WorkflowEdge;
  side: Side;
  from: Rect;
  to: Rect;
  text: string | undefined;
  halfWidth: number;
  lane: number;
}

export interface RunEdgeRoutes {
  routes: Record<string, EdgeRoute>;
  labels: Rect[];
  bounds: Rect;
}

const top = (d: Detour) => Math.min(d.from.y, d.to.y);
const bottom = (d: Detour) => Math.max(d.from.y, d.to.y) + RUN_NODE_SIZE.h;
const centerX = (r: Rect) => r.x + r.w / 2;
const outward = (side: Side) => (side === 'right' ? 1 : -1);
const edgeOf = (r: Rect, side: Side) => (side === 'right' ? r.x + r.w : r.x);

function straightLineHitsNode(from: Rect, to: Rect, others: Rect[]): boolean {
  return others.some((n) => {
    if (n.y <= from.y || n.y >= to.y) return false;
    const share = (n.y + n.h / 2 - from.y - from.h) / (to.y - from.y - from.h);
    const x = centerX(from) + (centerX(to) - centerX(from)) * share;
    return x > n.x - LANE_CLEARANCE && x < n.x + n.w + LANE_CLEARANCE;
  });
}

function detoursOf(graph: WorkflowGraph, rects: ReadonlyMap<string, Rect>): Detour[] {
  const kinds = new Map(graph.nodes.map((n) => [n.id, n.kind]));
  return graph.edges.flatMap((edge) => {
    const from = rects.get(edge.source);
    const to = rects.get(edge.target);
    if (!from || !to) return [];
    const goesBack = to.y <= from.y;
    const others = [...rects].filter(([id]) => id !== edge.source && id !== edge.target).map(([, r]) => r);
    if (!goesBack && !straightLineHitsNode(from, to, others)) return [];
    const text = edgeLabel(edge, kinds.get(edge.source));
    return [{ edge, side: goesBack ? ('right' as const) : ('left' as const), from, to, text, halfWidth: text ? labelSize(text).w / 2 : UNLABELLED_HALF_WIDTH, lane: 0 }];
  });
}

function assignLanes(detours: Detour[], nodes: Rect[]): Detour[] {
  const placed: Detour[] = [];
  for (const d of [...detours].sort((a, b) => bottom(a) - top(a) - (bottom(b) - top(b)))) {
    const out = outward(d.side);
    const beside = nodes.filter((n) => n.y >= top(d) && n.y < bottom(d));
    const nodeEdge = Math.max(...beside.map((n) => out * edgeOf(n, d.side)));
    let distance = nodeEdge + d.halfWidth + LANE_CLEARANCE;
    const neighbours = placed.filter((p) => p.side === d.side && top(p) <= bottom(d) && top(d) <= bottom(p)).sort((a, b) => out * a.lane - out * b.lane);
    for (const p of neighbours) {
      const needed = Math.max(d.halfWidth, p.halfWidth) + LANE_CLEARANCE;
      if (Math.abs(distance - out * p.lane) < needed) distance = out * p.lane + needed;
    }
    placed.push({ ...d, lane: out * distance });
  }
  return placed;
}

function portOffsets(detours: Detour[]): (nodeEnd: 'from' | 'to', d: Detour) => number {
  const ports = detours.flatMap((d) =>
    (['from', 'to'] as const).map((end) => ({ d, end, nodeId: end === 'from' ? d.edge.source : d.edge.target, legGoesUp: d[end].y > d[end === 'from' ? 'to' : 'from'].y })),
  );
  const offsets = new Map<string, number>();
  for (const port of ports) {
    const group = ports
      .filter((p) => p.nodeId === port.nodeId && p.d.side === port.d.side)
      .sort((a, b) => {
        if (a.legGoesUp !== b.legGoesUp) return a.legGoesUp ? -1 : 1;
        const innerFirst = Math.abs(a.d.lane - centerX(a.d.from)) - Math.abs(b.d.lane - centerX(b.d.from));
        return a.legGoesUp ? innerFirst : -innerFirst;
      });
    offsets.set(`${port.end}:${port.d.edge.id}`, (group.indexOf(port) - (group.length - 1) / 2) * PORT_SPACING);
  }
  return (end, d) => offsets.get(`${end}:${d.edge.id}`) ?? 0;
}

function roundedPath(points: Point[]): string {
  return points
    .map((p, i) => {
      const prev = points[i - 1];
      const next = points[i + 1];
      if (!prev) return `M ${p.x},${p.y}`;
      if (!next) return `L ${p.x},${p.y}`;
      const toward = (q: Point): Point => {
        const length = Math.hypot(q.x - p.x, q.y - p.y) || 1;
        const r = Math.min(CORNER_RADIUS, length / 2) / length;
        return { x: p.x + (q.x - p.x) * r, y: p.y + (q.y - p.y) * r };
      };
      const a = toward(prev);
      const b = toward(next);
      return `L ${a.x},${a.y} Q ${p.x},${p.y} ${b.x},${b.y}`;
    })
    .join(' ');
}

function detourPoints(d: Detour, nodes: Rect[], offset: ReturnType<typeof portOffsets>): Point[] {
  const out = outward(d.side);
  const neighbourInTheWay = (r: Rect) => nodes.some((n) => n.y === r.y && n !== r && out * centerX(n) > out * centerX(r) && out * centerX(n) < out * d.lane);
  const beside = (end: 'from' | 'to'): Point => ({ x: edgeOf(d[end], d.side), y: d[end].y + d[end].h / 2 + offset(end, d) });
  const below = d.from.y + d.from.h;
  const start = neighbourInTheWay(d.from)
    ? [
        { x: centerX(d.from), y: below },
        { x: centerX(d.from), y: below + ROW_GAP_OFFSET },
      ]
    : [beside('from')];
  const end = neighbourInTheWay(d.to)
    ? [
        { x: centerX(d.to), y: d.to.y - ROW_GAP_OFFSET },
        { x: centerX(d.to), y: d.to.y },
      ]
    : [beside('to')];
  return [...start, { x: d.lane, y: start.at(-1)!.y }, { x: d.lane, y: end[0]!.y }, ...end];
}

function labelRect(d: Detour, points: Point[], taken: Rect[]): Rect | null {
  if (!d.text) return null;
  const size = labelSize(d.text);
  const leg = points.filter((p) => p.x === d.lane).map((p) => p.y);
  const from = Math.min(...leg) + size.h;
  const to = Math.max(...leg) - size.h;
  const middle = (from + to) / 2;
  const at = (y: number): Rect => ({ x: d.lane - size.w / 2, y: y - size.h / 2, w: size.w, h: size.h });
  for (let shift = 0; middle + shift <= to; shift += LABEL_STEP) {
    const free = [at(middle - shift), at(middle + shift)].find((r) => !taken.some((o) => rectsOverlap(r, o, 4)));
    if (free) return free;
  }
  return at(middle);
}

function unionOf(rects: Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y };
}

export function runEdgeRoutes(laidOut: WorkflowGraph): RunEdgeRoutes {
  const rects = new Map<string, Rect>(laidOut.nodes.map((n) => [n.id, { ...n.position, ...RUN_NODE_SIZE }]));
  const nodes = [...rects.values()];
  if (!nodes.length) return { routes: {}, labels: [], bounds: { x: 0, y: 0, w: 0, h: 0 } };
  const detours = assignLanes(detoursOf(laidOut, rects), nodes);
  const offset = portOffsets(detours);
  const routes: Record<string, EdgeRoute> = {};
  const labels: Rect[] = [];
  const lanes: Rect[] = [];
  for (const d of detours) {
    const points = detourPoints(d, nodes, offset);
    const label = labelRect(d, points, [...nodes, ...labels]);
    if (label) labels.push(label);
    lanes.push({ x: d.lane, y: top(d), w: 0, h: bottom(d) - top(d) });
    routes[d.edge.id] = { path: roundedPath(points), label: label ? { x: d.lane, y: label.y + label.h / 2 } : { x: d.lane, y: (top(d) + bottom(d)) / 2 } };
  }
  return { routes, labels, bounds: unionOf([...nodes, ...labels, ...lanes]) };
}
