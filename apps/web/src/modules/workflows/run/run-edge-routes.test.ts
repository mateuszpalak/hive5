import { describe, expect, it } from 'vitest';
import type { WorkflowGraph } from '@hive/contracts';
import codeReview from '../../../../../../catalog/workflows/code-review-pr/0.1.0/workflow.json';
import featureDelivery from '../../../../../../catalog/workflows/feature-delivery/0.1.2/workflow.json';
import { labelSize, rectsOverlap, RUN_NODE_SIZE, type Rect } from '../graph-utils';
import { runEdgeRoutes } from './run-edge-routes';
import { runColumnLayout } from './run-layout';
import { readableViewport } from './run-viewport';

const graphOf = (json: unknown) => json as WorkflowGraph;

const node = (id: string, x: number, y: number) => ({ id, kind: 'approval' as const, label: id, position: { x, y }, config: {} });
const parallel: WorkflowGraph = {
  nodes: [node('split', 0, 0), node('security', -400, 100), node('docs', 400, 100), node('fix', 0, 200), node('sign', -400, 300), node('release', 200, 300)],
  edges: [
    { id: 'a', source: 'split', target: 'security' },
    { id: 'b', source: 'split', target: 'docs' },
    { id: 'c', source: 'security', target: 'fix' },
    { id: 'd', source: 'docs', target: 'fix' },
    { id: 'e', source: 'fix', target: 'sign' },
    { id: 'f', source: 'fix', target: 'release' },
    { id: 'back-security', source: 'sign', target: 'security', condition: 'reject', label: 'Back to security' },
    { id: 'back-docs', source: 'release', target: 'docs', condition: 'reject', label: 'Update the docs' },
  ],
};

const cases: [string, WorkflowGraph][] = [
  ['feature-delivery', graphOf(featureDelivery)],
  ['code-review-pr', graphOf(codeReview)],
  ['parallel branches', parallel],
];

function setup(graph: WorkflowGraph) {
  const laidOut = runColumnLayout(graph);
  const nodes: Rect[] = laidOut.nodes.map((n) => ({ ...n.position, ...RUN_NODE_SIZE }));
  return { laidOut, nodes, ...runEdgeRoutes(laidOut) };
}

describe('loops on the run diagram (PLQ-906)', () => {
  it.each(cases)('%s: labels of routed edges overlap neither a step nor each other', (_, graph) => {
    const { nodes, labels } = setup(graph);
    expect(labels.length).toBeGreaterThan(0);
    labels.forEach((label, i) => {
      for (const n of nodes) expect(rectsOverlap(label, n)).toBe(false);
      for (const other of labels.slice(i + 1)) expect(rectsOverlap(label, other)).toBe(false);
    });
  });

  it.each(cases)('%s: every loop that shares a stretch of the diagram has its own lane, clear of the labels of the others', (_, graph) => {
    const { laidOut, routes, labels } = setup(graph);
    const y = new Map(laidOut.nodes.map((n) => [n.id, n.position.y]));
    const loops = graph.edges.filter((e) => y.get(e.target)! <= y.get(e.source)!);
    expect(loops.length === 0 || loops.every((e) => routes[e.id])).toBe(true);
    const lanes = loops.map((e) => ({ x: routes[e.id]!.label.x, from: y.get(e.target)!, to: y.get(e.source)! }));
    lanes.forEach((a, i) =>
      lanes.slice(i + 1).forEach((b) => {
        if (a.from <= b.to && b.from <= a.to) expect(Math.abs(a.x - b.x)).toBeGreaterThanOrEqual(8);
      }),
    );
    for (const lane of lanes) {
      const crossed = labels.filter((l) => l.x + l.w / 2 !== lane.x && lane.x > l.x && lane.x < l.x + l.w && l.y < lane.to && l.y + l.h > lane.from);
      expect(crossed).toEqual([]);
    }
  });

  it('counts lanes and labels as part of the diagram, so the opening view does not clip them', () => {
    const { bounds, labels } = setup(graphOf(featureDelivery));
    const size = { width: 768, height: 700 };
    const view = readableViewport({ bounds, size, focus: { x: 0, y: 0 } });
    for (const l of labels) {
      expect(l.x * view.zoom + view.x).toBeGreaterThanOrEqual(0);
      expect((l.x + l.w) * view.zoom + view.x).toBeLessThanOrEqual(size.width);
    }
    expect(Math.max(...labels.map((l) => l.w))).toBeGreaterThanOrEqual(labelSize('Needs changes').w);
  });

  it('keeps a branch that a later gate can send back beside its siblings', () => {
    const { laidOut } = setup(parallel);
    const y = (id: string) => laidOut.nodes.find((n) => n.id === id)!.position.y;
    expect(y('docs')).toBe(y('security'));
    expect(y('docs')).toBeLessThan(y('fix'));
  });
});
