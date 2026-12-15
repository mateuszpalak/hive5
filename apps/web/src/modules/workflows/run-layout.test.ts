import { describe, expect, it } from 'vitest';
import type { WorkflowGraph, WorkflowNode } from '@hive/contracts';
import { RUN_NODE_SIZE } from './graph-utils';
import { runColumnLayout } from './run/run-layout';

const node = (id: string, kind: WorkflowNode['kind'], x: number, y: number): WorkflowNode => ({ id, kind, label: id, position: { x, y }, config: {} });
const pos = (g: WorkflowGraph, id: string) => g.nodes.find((n) => n.id === id)!.position;

describe('run graph layout', () => {
  it('puts a linear workflow in one centred column of equal nodes, whatever the saved positions', () => {
    const graph: WorkflowGraph = {
      nodes: [node('start', 'start', 40, 0), node('build', 'agent', -120, 140), node('gate', 'approval', 300, 300), node('end', 'end', 10, 500)],
      edges: [
        { id: 'a', source: 'start', target: 'build' },
        { id: 'b', source: 'build', target: 'gate' },
        { id: 'c', source: 'gate', target: 'end', condition: 'approve' },
        { id: 'r', source: 'gate', target: 'build', condition: 'reject' },
      ],
    };
    const laid = runColumnLayout(graph);
    const xs = new Set(laid.nodes.map((n) => n.position.x));
    expect([...xs]).toEqual([-RUN_NODE_SIZE.w / 2]);
    const ys = ['start', 'build', 'gate', 'end'].map((id) => pos(laid, id).y);
    expect(ys).toEqual([...ys].sort((a, b) => a - b));
    expect(new Set(ys).size).toBe(4);
    expect(ys[1]! - ys[0]!).toBeLessThan(ys[3]! - ys[2]!);
  });

  it('places branches side by side in the saved left-to-right order', () => {
    const graph: WorkflowGraph = {
      nodes: [node('start', 'start', 0, 0), node('check', 'condition', 0, 100), node('no', 'action', 200, 200), node('yes', 'action', -200, 200)],
      edges: [
        { id: 'a', source: 'start', target: 'check' },
        { id: 'y', source: 'check', target: 'yes', condition: 'true' },
        { id: 'n', source: 'check', target: 'no', condition: 'false' },
      ],
    };
    const laid = runColumnLayout(graph);
    expect(pos(laid, 'yes').y).toBe(pos(laid, 'no').y);
    expect(pos(laid, 'yes').x).toBeLessThan(pos(laid, 'no').x);
    expect(pos(laid, 'no').x - pos(laid, 'yes').x).toBeGreaterThan(RUN_NODE_SIZE.w);
  });
});
