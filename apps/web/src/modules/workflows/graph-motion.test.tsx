import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import type { WorkflowGraph, WorkflowStepStatus } from '@hive/contracts';
import { FlowNode } from './FlowNode';
import { entranceDelays, GraphEntranceContext } from './graph-entrance';
import { graphToFlow, nextPosition, type FlowNodeData } from './graph-utils';
import type { RunStep } from './types';

afterEach(cleanup);

const at = (id: string, y: number) => ({ id, position: { x: 0, y } });

describe('the entrance of a diagram (PLQ-991)', () => {
  it('goes from top to bottom with gaps that get shorter, and stays short for a long workflow', () => {
    const delays = [...entranceDelays(Array.from({ length: 30 }, (_, i) => at(`n${i}`, i * 100))).values()];
    expect(delays[0]).toBe(0);
    expect(delays[1]! - delays[0]!).toBeGreaterThan(delays[3]! - delays[2]!);
    expect(Math.max(...delays)).toBeLessThanOrEqual(320);
  });

  it('shows the steps of one row together', () => {
    const delays = entranceDelays([at('a', 0), at('b', 100), { id: 'c', position: { x: 300, y: 100 } }]);
    expect(delays.get('b')).toBe(delays.get('c'));
  });
});

const nodeProps = (status: WorkflowStepStatus) =>
  ({ id: 'plan', data: { kind: 'action', label: 'Plan', config: {}, status } satisfies FlowNodeData, selected: false }) as unknown as Parameters<typeof FlowNode>[0];
const tree = (status: WorkflowStepStatus) => (
  <ReactFlowProvider>
    <GraphEntranceContext.Provider value={new Map([['plan', 0]])}>
      <FlowNode {...nodeProps(status)} />
    </GraphEntranceContext.Provider>
  </ReactFlowProvider>
);

describe('a step of a run (PLQ-991)', () => {
  it('answers when it finishes, not when a finished run is opened', () => {
    const view = render(tree('succeeded'));
    expect(screen.queryByTestId('node-finished')).toBeNull();
    view.unmount();
    const live = render(tree('running'));
    expect(live.container.querySelector('.wf-running')).toBeTruthy();
    live.rerender(tree('succeeded'));
    expect(screen.getByTestId('node-finished')).toBeTruthy();
    expect(live.container.querySelector('.wf-running')).toBeNull();
  });
});

describe('the light on a line (PLQ-991)', () => {
  it('runs only into a step that works now', () => {
    const graph: WorkflowGraph = {
      nodes: ['a', 'b'].map((id, i) => ({ id, kind: 'action' as const, label: id, position: { x: 0, y: i * 100 }, config: {} })),
      edges: [{ id: 'e', source: 'a', target: 'b' }],
    };
    const flowing = (status: WorkflowStepStatus) => graphToFlow(graph, { steps: { b: { nodeId: 'b', status, attempt: 1 } as RunStep }, edgeStates: { e: 'taken' } }).edges[0]?.data;
    expect(flowing('running')).toMatchObject({ taken: true, flowing: true });
    expect(flowing('blocked')?.flowing).toBeUndefined();
    expect(flowing('succeeded')?.flowing).toBeUndefined();
  });
});

describe('a step added in the editor (PLQ-991)', () => {
  it('stands next to a step that is already there, never on it', () => {
    const anchor = { x: 0, y: 0 };
    expect(nextPosition([{ position: anchor }], anchor)).toEqual({ x: 0, y: 130 });
    expect(nextPosition([{ position: anchor }, { position: { x: 0, y: 110 } }], anchor)).toEqual({ x: 280, y: 130 });
    expect(nextPosition([{ position: anchor }, { position: { x: 0, y: 110 } }, { position: { x: 280, y: 130 } }], anchor)).toEqual({ x: -280, y: 130 });
  });
});
