import { describe, expect, it } from 'vitest';
import type { WorkflowEdge, WorkflowGraph, WorkflowNode, WorkflowNodeKind } from '@hive/contracts';
import { classifyEdge, hasErrors, indexGraph, normalizeGraph, validateGraph } from './graph.ts';
import { deriveRunStatus, edgesFrom, evaluateEdges, loopBody, nodeReadiness, plan, type EdgeStates, type NodeRuntime } from './planner.ts';
import { TEMPLATES } from './templates.ts';

const n = (id: string, kind: WorkflowNodeKind, config: WorkflowNode['config'] = {}): WorkflowNode => ({ id, kind, label: id, position: { x: 0, y: 0 }, config });
const e = (source: string, target: string, condition?: string): WorkflowEdge => ({ id: `${source}->${target}`, source, target, ...(condition ? { condition } : {}) });

function runtime(graph: WorkflowGraph, overrides: Record<string, NodeRuntime['status']> = {}): Map<string, NodeRuntime> {
  return new Map(graph.nodes.map((node) => [node.id, { status: overrides[node.id] ?? 'pending', attempt: 1 }]));
}

const linear: WorkflowGraph = {
  nodes: [n('start', 'start'), n('a', 'agent', { agentSlug: 'x', instruction: 'i' }), n('end', 'end')],
  edges: [e('start', 'a'), e('a', 'end')],
};

// start → cond → (true) yes → join ; (false) no → join ; join → end
const branching: WorkflowGraph = {
  nodes: [
    n('start', 'start'),
    n('cond', 'condition', { expression: 'x > 1' }),
    n('yes', 'action', { action: 'hive.set' }),
    n('no', 'action', { action: 'hive.set' }),
    n('join', 'action', { action: 'hive.set' }),
    n('end', 'end'),
  ],
  edges: [e('start', 'cond'), e('cond', 'yes', 'true'), e('cond', 'no', 'false'), e('yes', 'join'), e('no', 'join'), e('join', 'end')],
};

// start → work → gate ─approve→ end ; gate ─reject→ work (loop)
const loop: WorkflowGraph = {
  nodes: [n('start', 'start'), n('work', 'agent', { agentSlug: 'x', instruction: 'i' }), n('gate', 'approval', { approvers: 'starter', criteria: 'ok' }), n('end', 'end')],
  edges: [e('start', 'work'), e('work', 'gate'), e('gate', 'end'), e('gate', 'work', 'reject')],
};

describe('graph normalization & validation', () => {
  it('accepts React-Flow style type/data and fills defaults', () => {
    const g = normalizeGraph({
      nodes: [
        { id: 's', type: 'start', data: { label: 'Start' } },
        { id: 'a', type: 'agent', position: { x: 10, y: 20 }, data: { label: 'Agent', agentSlug: 'dev', instruction: 'Hi' } },
      ],
      edges: [{ source: 's', target: 'a', condition: '' }],
    });
    expect(g.nodes[0]).toEqual({ id: 's', kind: 'start', label: 'Start', position: { x: 0, y: 0 }, config: {} });
    expect(g.nodes[1]!.config).toEqual({ agentSlug: 'dev', instruction: 'Hi' });
    expect(g.edges[0]).toEqual({ id: 'e1-s-a', source: 's', target: 'a' });
  });

  it('accepts { graph: {...} } wrappers', () => {
    const g = normalizeGraph({ name: 'x', graph: { nodes: [{ id: 's', kind: 'start' }], edges: [] } });
    expect(g.nodes).toHaveLength(1);
  });

  it('rejects unknown node kinds', () => {
    expect(() => normalizeGraph({ nodes: [{ id: 'x', kind: 'magic' }], edges: [] })).toThrow();
  });

  it('reports structural and config errors', () => {
    const issues = validateGraph({
      nodes: [n('a', 'agent'), n('c', 'condition', { expression: 'a ==' }), n('x', 'action', { action: 'bad name' }), n('a', 'end')],
      edges: [e('a', 'ghost'), { id: 'bad', source: 'c', target: 'x', condition: '((' }],
    });
    const messages = issues.map((i) => i.message).join('\n');
    expect(hasErrors(issues)).toBe(true);
    expect(messages).toMatch(/węzeł Start/);
    expect(messages).toMatch(/Zduplikowany identyfikator węzła/);
    expect(messages).toMatch(/nieistniejący węzeł/);
    expect(messages).toMatch(/wybierz agenta/);
    expect(messages).toMatch(/Warunek „c”/);
    expect(messages).toMatch(/aplikacja\.akcja/);
    expect(messages).toMatch(/Warunek krawędzi/);
  });

  it('warns about unreachable nodes and missing end', () => {
    const issues = validateGraph({ nodes: [n('s', 'start'), n('lonely', 'action', { action: 'hive.set' })], edges: [] });
    expect(hasErrors(issues)).toBe(false);
    expect(issues.some((i) => i.nodeId === 'lonely' && /nieosiągalny/.test(i.message))).toBe(true);
    expect(issues.some((i) => /Brak węzła Koniec/.test(i.message))).toBe(true);
  });

  it('every built-in template is valid', () => {
    for (const t of TEMPLATES) {
      const errors = validateGraph(t.graph).filter((i) => i.level === 'error' && !/wybierz agenta/.test(i.message));
      expect(errors, t.id).toEqual([]);
      expect(normalizeGraph(t.graph)).toEqual(t.graph);
    }
  });

  it('classifies edge shorthands per source kind', () => {
    expect(classifyEdge({}, 'approval')).toEqual({ kind: 'decision', decision: 'approve' });
    expect(classifyEdge({ condition: 'Odrzucono' }, 'approval')).toEqual({ kind: 'decision', decision: 'reject' });
    expect(classifyEdge({ condition: 'tak' }, 'condition')).toEqual({ kind: 'bool', value: true });
    expect(classifyEdge({ condition: 'false' }, 'condition')).toEqual({ kind: 'bool', value: false });
    expect(classifyEdge({ condition: 'else' }, 'agent')).toEqual({ kind: 'else' });
    expect(classifyEdge({}, 'agent')).toEqual({ kind: 'always' });
    expect(classifyEdge({ condition: 'x > 1' }, 'agent')).toEqual({ kind: 'expression', expression: 'x > 1' });
  });

  it('detects back edges (loops)', () => {
    const idx = indexGraph(loop);
    expect([...idx.backEdges]).toEqual(['gate->work']);
    expect(indexGraph(branching).backEdges.size).toBe(0);
    expect([...loopBody(idx, 'gate->work')].sort()).toEqual(['end', 'gate', 'work']);
    expect(edgesFrom(idx, ['gate']).sort()).toEqual(['gate->end', 'gate->work']);
  });
});

describe('planner', () => {
  it('starts the start node first, then follows taken edges', () => {
    const idx = indexGraph(linear);
    expect(plan(idx, runtime(linear), {}).start).toEqual(['start']);
    const edges: EdgeStates = { 'start->a': 'taken' };
    expect(plan(idx, runtime(linear, { start: 'succeeded' }), edges).start).toEqual(['a']);
    expect(plan(idx, runtime(linear, { start: 'succeeded', a: 'running' }), edges).start).toEqual([]);
  });

  it('dead-path elimination skips the untaken branch and joins', () => {
    const idx = indexGraph(branching);
    const ev = evaluateEdges(idx, 'cond', { result: true });
    expect(ev.states).toEqual({ 'cond->yes': 'taken', 'cond->no': 'skipped' });
    const edges: EdgeStates = { 'start->cond': 'taken', ...ev.states };
    const p = plan(idx, runtime(branching, { start: 'succeeded', cond: 'succeeded' }), edges);
    expect(p.start).toEqual(['yes']);
    expect(p.skip).toEqual(['no']);
    expect(p.edgeUpdates).toEqual({ 'no->join': 'skipped' });
    // join waits for yes
    const edges2 = { ...edges, ...p.edgeUpdates };
    expect(nodeReadiness(idx, 'join', edges2)).toBe('wait');
    expect(nodeReadiness(idx, 'join', { ...edges2, 'yes->join': 'taken' })).toBe('ready');
  });

  it('skips whole downstream when every incoming edge is skipped', () => {
    const idx = indexGraph(branching);
    const edges: EdgeStates = { 'start->cond': 'taken', 'cond->yes': 'skipped', 'cond->no': 'skipped' };
    const p = plan(idx, runtime(branching, { start: 'succeeded', cond: 'succeeded' }), edges);
    expect(p.start).toEqual([]);
    expect(p.skip.sort()).toEqual(['end', 'join', 'no', 'yes']);
  });

  it("join: 'any' starts on the first taken edge", () => {
    const g: WorkflowGraph = {
      ...branching,
      nodes: branching.nodes.map((node) => (node.id === 'join' ? { ...node, config: { ...node.config, join: 'any' } } : node)),
    };
    const idx = indexGraph(g);
    expect(nodeReadiness(idx, 'join', { 'yes->join': 'taken' })).toBe('ready');
    expect(nodeReadiness(idx, 'join', { 'yes->join': 'skipped' })).toBe('wait');
    expect(nodeReadiness(idx, 'join', { 'yes->join': 'skipped', 'no->join': 'skipped' })).toBe('skip');
  });

  it('parallel branches start together', () => {
    const g: WorkflowGraph = {
      nodes: [n('s', 'start'), n('a', 'action', { action: 'hive.set' }), n('b', 'action', { action: 'hive.set' }), n('end', 'end')],
      edges: [e('s', 'a'), e('s', 'b'), e('a', 'end'), e('b', 'end')],
    };
    const idx = indexGraph(g);
    const ev = evaluateEdges(idx, 's', {});
    expect(plan(idx, runtime(g, { s: 'succeeded' }), ev.states).start).toEqual(['a', 'b']);
  });

  it('approval decisions route along approve / reject edges and loops are reported', () => {
    const idx = indexGraph(loop);
    const approve = evaluateEdges(idx, 'gate', { decision: 'approve' });
    expect(approve.states).toEqual({ 'gate->end': 'taken', 'gate->work': 'skipped' });
    expect(approve.loops).toEqual([]);
    const reject = evaluateEdges(idx, 'gate', { decision: 'reject' });
    expect(reject.states).toEqual({ 'gate->end': 'skipped', 'gate->work': 'taken' });
    expect(reject.loops).toEqual(['gate->work']);
  });

  it('loop-back edges do not block the first pass (no deadlock)', () => {
    const idx = indexGraph(loop);
    expect(nodeReadiness(idx, 'work', { 'start->work': 'taken' })).toBe('ready');
  });

  it('else edges are taken only when nothing else is', () => {
    const g: WorkflowGraph = {
      nodes: [n('s', 'start'), n('a', 'action', { action: 'hive.set' }), n('b', 'action', { action: 'hive.set' }), n('c', 'action', { action: 'hive.set' })],
      edges: [e('s', 'a', 'x == 1'), e('s', 'b', 'x == 2'), e('s', 'c', 'else')],
    };
    const idx = indexGraph(g);
    expect(evaluateEdges(idx, 's', { x: 2 }).states).toEqual({ 's->a': 'skipped', 's->b': 'taken', 's->c': 'skipped' });
    expect(evaluateEdges(idx, 's', { x: 9 }).states).toEqual({ 's->a': 'skipped', 's->b': 'skipped', 's->c': 'taken' });
  });

  it('expression errors are reported and treated as not taken', () => {
    const g: WorkflowGraph = { nodes: [n('s', 'start'), n('a', 'end')], edges: [e('s', 'a', 'lower(')] };
    const ev = evaluateEdges(indexGraph(g), 's', {});
    expect(ev.states).toEqual({ 's->a': 'skipped' });
    expect(ev.errors).toHaveLength(1);
  });

  it('orphan nodes are skipped', () => {
    const g: WorkflowGraph = { nodes: [n('s', 'start'), n('orphan', 'action', { action: 'hive.set' })], edges: [] };
    expect(plan(indexGraph(g), runtime(g), {}).skip).toEqual(['orphan']);
  });

  it('derives run status from node states', () => {
    expect(deriveRunStatus(runtime(linear, { start: 'running' }))).toBe('running');
    expect(deriveRunStatus(runtime(linear, { start: 'succeeded', a: 'blocked' }))).toBe('blocked');
    expect(deriveRunStatus(runtime(linear, { start: 'succeeded', a: 'succeeded', end: 'succeeded' }))).toBe('idle');
  });
});
