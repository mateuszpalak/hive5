import { describe, expect, it } from 'vitest';
import type { WorkflowGraph } from '@hive/contracts';
import { defaultNode, deviceHoldOf, edgeKind, edgeLabel, flowToGraph, graphToFlow, latestSteps, newEdgeId, newNodeId, nextPosition, nodeSubtitle, restyleEdge, runEdgeVisual } from './graph-utils';
import { EDGE_COLORS, stepStatusMeta } from './meta';
import { parseContextValue, rowsToContext, startInputs } from './StartRunDialog';
import type { RunStep } from './types';

const graph: WorkflowGraph = {
  nodes: [
    { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
    { id: 'work', kind: 'agent', label: 'Praca', position: { x: 0, y: 130 }, config: { agentSlug: 'writer', instruction: 'x' } },
    { id: 'gate', kind: 'approval', label: 'Akceptacja', position: { x: 0, y: 260 }, config: { approvers: 'starter' } },
    { id: 'end', kind: 'end', label: 'Koniec', position: { x: 0, y: 390 }, config: {} },
  ],
  edges: [
    { id: 'e1', source: 'start', target: 'work' },
    { id: 'e2', source: 'work', target: 'gate' },
    { id: 'e3', source: 'gate', target: 'end' },
    { id: 'e4', source: 'gate', target: 'work', condition: 'reject', label: 'Do poprawki' },
  ],
};

function step(nodeId: string, status: RunStep['status'], attempt = 1): RunStep {
  return { id: `${nodeId}-${attempt}`, runId: 'r', nodeId, nodeKind: 'agent', status, attempt, input: {}, output: null, log: '', error: null, meta: {}, startedAt: null, finishedAt: null };
}

describe('graph ↔ flow conversion', () => {
  it('round-trips a graph through React Flow nodes/edges', () => {
    const { nodes, edges } = graphToFlow(graph);
    expect(nodes).toHaveLength(4);
    expect(nodes[1]!.data).toMatchObject({ kind: 'agent', label: 'Praca', subtitle: 'writer' });
    expect(edges.find((e) => e.id === 'e3')!.label).toBe('Zatwierdzono');
    expect(edges.find((e) => e.id === 'e4')!.label).toBe('Do poprawki');
    expect(flowToGraph(nodes, edges)).toEqual(graph);
  });

  it('uses agent names from the catalog in subtitles', () => {
    const { nodes } = graphToFlow(graph, { agentNames: new Map([['writer', 'Pisarz']]) });
    expect(nodes[1]!.data.subtitle).toBe('Pisarz');
  });

  it('attaches issues to nodes', () => {
    const { nodes } = graphToFlow(graph, { issues: [{ level: 'error', nodeId: 'work', message: 'wybierz agenta' }] });
    expect(nodes[1]!.data.issues).toEqual([{ level: 'error', message: 'wybierz agenta' }]);
    expect(nodes[0]!.data.issues).toBeUndefined();
  });

  it('marks run statuses and animates edges into running steps', () => {
    const steps = latestSteps([step('start', 'succeeded'), step('work', 'succeeded'), step('work', 'running', 2), step('gate', 'succeeded')]);
    expect(steps['work']!.attempt).toBe(2);
    const { nodes, edges } = graphToFlow(graph, { steps, edgeStates: { e1: 'taken', e2: 'taken', e3: 'skipped', e4: 'taken' } });
    expect(nodes.find((n) => n.id === 'work')!.data).toMatchObject({ status: 'running', attempt: 2 });
    expect(nodes.find((n) => n.id === 'end')!.data.status).toBe('pending');
    const e4 = edges.find((e) => e.id === 'e4')!;
    expect(e4.animated).toBe(true);
    expect(e4.style?.stroke).toBe(EDGE_COLORS.active);
    expect(edges.find((e) => e.id === 'e3')!.style?.strokeDasharray).toBe('4 4');
  });

  it('edge visuals: taken reject edges are red, finished taken edges green', () => {
    expect(runEdgeVisual(graph.edges[3]!, 'reject', 'taken', 'succeeded', 'succeeded').style?.stroke).toBe(EDGE_COLORS.reject);
    expect(runEdgeVisual(graph.edges[0]!, 'always', 'taken', 'succeeded', 'succeeded').style?.stroke).toBe(EDGE_COLORS.taken);
    expect(runEdgeVisual(graph.edges[0]!, 'always', undefined, 'pending', 'running').style?.strokeDasharray).toBe('6 4');
  });
});

describe('edge conditions', () => {
  it('classifies shorthands like the server', () => {
    expect(edgeKind({}, 'approval')).toBe('approve');
    expect(edgeKind({ condition: 'Odrzucono' }, 'approval')).toBe('reject');
    expect(edgeKind({ condition: 'tak' }, 'condition')).toBe('true');
    expect(edgeKind({ condition: 'nie' }, 'condition')).toBe('false');
    expect(edgeKind({ condition: 'else' }, 'agent')).toBe('else');
    expect(edgeKind({ condition: 'a == 1' }, 'agent')).toBe('expression');
    expect(edgeKind({}, 'agent')).toBe('always');
  });

  it('labels edges and truncates long expressions', () => {
    expect(edgeLabel({ id: 'x', source: 'a', target: 'b', condition: 'true' }, 'condition')).toBe('Tak');
    expect(edgeLabel({ id: 'x', source: 'a', target: 'b' }, 'agent')).toBeUndefined();
    expect(edgeLabel({ id: 'x', source: 'a', target: 'b', condition: 'context.something.very.long == "abc"' }, 'agent')).toMatch(/…$/);
  });

  it('restyles an edge after its condition changes', () => {
    const e = restyleEdge({ id: 'e', source: 'gate', target: 'work', data: { condition: 'reject' } }, 'approval');
    expect(e.label).toBe('Odrzucono');
    expect(e.style?.strokeDasharray).toBe('6 4');
    const e2 = restyleEdge({ ...e, data: {} }, 'approval');
    expect(e2.label).toBe('Zatwierdzono');
  });
});

describe('editor helpers', () => {
  it('generates unique ids', () => {
    expect(newNodeId('agent', ['agent', 'agent-2'])).toBe('agent-3');
    expect(newNodeId('human_task', [])).toBe('human-task');
    expect(newEdgeId('a', 'b', ['e-a-b'])).toBe('e-a-b-2');
  });

  it('creates default nodes and positions them below', () => {
    const n = defaultNode('approval', 'gate-2', { x: 5, y: 6 });
    expect(n).toMatchObject({ id: 'gate-2', kind: 'approval', label: 'Bramka akceptacji', config: { approvers: 'starter', onReject: 'route' } });
    expect(nextPosition([{ position: { x: 10, y: 50 } }, { position: { x: 30, y: 200 } }])).toEqual({ x: 30, y: 330 });
    expect(nextPosition([], undefined)).toEqual({ x: 0, y: 0 });
    expect(nextPosition([], { x: 1, y: 2 })).toEqual({ x: 1, y: 132 });
  });

  it('summarises node configs', () => {
    expect(nodeSubtitle({ kind: 'approval', config: { approvers: ['a', 'b'] } })).toBe('2 os. zatwierdzających');
    expect(nodeSubtitle({ kind: 'approval', config: { approvers: 'project_admins' } })).toBe('Administratorzy');
    expect(nodeSubtitle({ kind: 'action', config: {} })).toBe('wybierz akcję');
    expect(nodeSubtitle({ kind: 'end', config: { outcome: 'failed' } })).toBe('kończy błędem');
  });
});

describe('run launcher context', () => {
  it('parses typed values', () => {
    expect(parseContextValue('42')).toBe(42);
    expect(parseContextValue('true')).toBe(true);
    expect(parseContextValue('null')).toBeNull();
    expect(parseContextValue('{"a":1}')).toEqual({ a: 1 });
    expect(parseContextValue('[1,2]')).toEqual([1, 2]);
    expect(parseContextValue('{zły json}')).toBe('{zły json}');
    expect(parseContextValue('acme/hive')).toBe('acme/hive');
  });

  it('builds the context object from rows, skipping empty keys', () => {
    expect(
      rowsToContext([
        { key: 'repo', value: 'acme/hive' },
        { key: ' number ', value: '7' },
        { key: '', value: 'x' },
      ]),
    ).toEqual({ repo: 'acme/hive', number: 7 });
  });
});

describe('start inputs', () => {
  it('reads inputs declared on the start node', () => {
    const g: WorkflowGraph = {
      nodes: [{ id: 's', kind: 'start', label: 'S', position: { x: 0, y: 0 }, config: { inputs: [{ key: 'repo', label: 'Repozytorium', required: true }, { key: 'url' }, { label: 'bez klucza' }] } }],
      edges: [],
    };
    expect(startInputs(g)).toEqual([
      { key: 'repo', label: 'Repozytorium', required: true },
      { key: 'url', label: 'url', required: false },
    ]);
    expect(startInputs(undefined)).toEqual([]);
  });
});

describe('graphToWorkflowFile', () => {
  it('converts a definition into the catalog format with agent slugs', async () => {
    const { graphToWorkflowFile } = await import('./graph-utils');
    const file = graphToWorkflowFile(
      {
        nodes: [
          { id: 's', kind: 'start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
          { id: 'a', kind: 'agent', label: 'Plan', position: { x: 0, y: 100 }, config: { agentId: 'id-1', instruction: 'Zaplanuj' } },
          { id: 'e', kind: 'end', label: 'Koniec', position: { x: 0, y: 200 }, config: {} },
        ],
        edges: [
          { id: 'e1', source: 's', target: 'a' },
          { id: 'e2', source: 'a', target: 'e' },
        ],
      },
      new Map([['id-1', 'tech-planner']]),
    );
    expect(file.nodes[1]).toEqual({ id: 'a', type: 'agent', position: { x: 0, y: 100 }, data: { label: 'Plan', agentSlug: 'tech-planner', instruction: 'Zaplanuj' } });
  });
});

describe('remote A2A agent steps', () => {
  it('shows the remote agent in the node subtitle', () => {
    const names = new Map([['a2a:tlumacz', 'Tłumacz']]);
    expect(nodeSubtitle({ kind: 'agent', config: { remoteAgent: 'tlumacz', instruction: 'x' } }, { agents: names })).toBe('Tłumacz · A2A');
    expect(nodeSubtitle({ kind: 'agent', config: { remoteAgent: 'inny' } })).toBe('inny · A2A');
  });
});

describe('loop-back edges', () => {
  it('routes edges that go up around the side, normal edges stay bezier', async () => {
    const { loopBackPath } = await import('./graph-utils');
    expect(loopBackPath({ x: 100, y: 100 }, { x: 100, y: 300 })).toBeNull();
    const loop = loopBackPath({ x: 100, y: 400 }, { x: 100, y: 100 });
    expect(loop).not.toBeNull();
    expect(loop!.label.x).toBeGreaterThan(200);
    expect(loop!.label.y).toBe(250);
    expect(loop!.path.startsWith('M 100,400')).toBe(true);
  });
});

describe('a step without a device (PLQ-577, D60 a1)', () => {
  const hold = { state: 'waiting', deviceId: 'd1', anyDevice: true, deadline: '2026-12-04T12:00:00.000Z' };
  it('marks a blocked step with a runner hold as waiting for a device, not for a person', () => {
    expect(deviceHoldOf({ status: 'blocked', output: { runnerHold: hold } })).toEqual({ deviceHold: 'waiting' });
    expect(deviceHoldOf({ status: 'blocked', output: { runnerHold: { state: 'blocked', reason: 'no_device' } } })).toEqual({ deviceHold: 'blocked' });
    // a blocked step waiting for a person (an approval, a payer's limit) keeps the amber hand
    expect(deviceHoldOf({ status: 'blocked', output: { payerBlocked: 'limit' } })).toEqual({});
    expect(deviceHoldOf({ status: 'running', output: { runnerHold: hold } })).toEqual({});
    expect(stepStatusMeta('blocked', 'waiting').tone).toBe('info');
    expect(stepStatusMeta('blocked', 'blocked').tone).toBe('warning');
    expect(stepStatusMeta('blocked').tone).toBe('waiting');
    const steps = { work: { id: 's1', nodeId: 'work', status: 'blocked', attempt: 1, output: { runnerHold: hold } } as unknown as RunStep };
    expect(graphToFlow(graph, { steps }).nodes.find((n) => n.id === 'work')?.data.deviceHold).toBe('waiting');
  });
});
