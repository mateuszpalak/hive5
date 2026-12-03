import { describe, expect, it } from 'vitest';
import { DEFAULT_FLOW_BUDGET, type WorkflowGraph, type WorkflowLongFlowDefault } from '@hive/contracts';
import { approvalChanges, classifyEdge, decisionOptions, indexGraph, validateGraph } from './graph.ts';
import { parseRecommendation } from './executors.ts';
import { parseRunLongFlow, resolveRunLongFlow, stepLongFlowRequest } from './long-flow.ts';
import { evaluateEdges } from './planner.ts';

/** PLQ-561 (D57) part 5: pure rules of "Decide and report" per workflow and the decision point. */

const AUTHOR = '11111111-1111-4111-8111-111111111111';
const ADMIN = '22222222-2222-4222-8222-222222222222';
const MEMBER = '33333333-3333-4333-8333-333333333333';
const SETTINGS = { mode: 'decide_and_report', budget: DEFAULT_FLOW_BUDGET, toolApprovalPolicy: 'wait', planFirstAtStart: true, resumeAfterReset: false } as const;
const byAuthor: WorkflowLongFlowDefault = { settings: SETTINGS, setBy: AUTHOR, setAt: '2026-12-03T00:00:00.000Z' };
const byAdmin: WorkflowLongFlowDefault = { ...byAuthor, setBy: ADMIN };

describe('resolveRunLongFlow', () => {
  it('unattended starts use the default only when the author set it and pays', () => {
    expect(resolveRunLongFlow({ workflowDefault: byAuthor, start: 'unattended', authorId: AUTHOR, payerId: AUTHOR })).toEqual({
      ok: true,
      longFlow: { settings: SETTINGS, enabledBy: AUTHOR, via: 'app', source: 'workflow_default' },
      note: null,
    });
    expect(resolveRunLongFlow({ workflowDefault: byAdmin, start: 'unattended', authorId: AUTHOR, payerId: AUTHOR })).toMatchObject({ longFlow: null, note: 'author_did_not_set_it' });
    expect(resolveRunLongFlow({ workflowDefault: byAuthor, start: 'unattended', authorId: AUTHOR, payerId: null })).toMatchObject({ longFlow: null, note: 'author_does_not_pay' });
    // a request does not switch it on for an unattended start
    expect(resolveRunLongFlow({ workflowDefault: null, start: 'unattended', authorId: AUTHOR, payerId: AUTHOR, requested: SETTINGS })).toMatchObject({ longFlow: null });
  });

  it('agent starts never use it', () => {
    expect(resolveRunLongFlow({ workflowDefault: byAuthor, start: 'agent', authorId: AUTHOR, payerId: AUTHOR, requested: SETTINGS, via: 'app' })).toMatchObject({
      ok: true,
      longFlow: null,
      note: 'agent_start',
    });
  });

  it('a start by hand: the default in the app, switching off always, on only as the payer in the app', () => {
    const manual = { start: 'manual' as const, authorId: AUTHOR, payerId: MEMBER, starterId: MEMBER, starterRole: 'member' as const };
    expect(resolveRunLongFlow({ ...manual, workflowDefault: byAuthor, via: 'app' })).toMatchObject({ longFlow: { enabledBy: MEMBER, via: 'app', source: 'workflow_default' } });
    expect(resolveRunLongFlow({ ...manual, workflowDefault: byAuthor, via: 'api' })).toMatchObject({ longFlow: null, note: 'not_in_app' });
    expect(resolveRunLongFlow({ ...manual, workflowDefault: byAuthor, via: 'app', requested: { mode: 'ask' } })).toMatchObject({ longFlow: null, note: 'switched_off' });
    expect(resolveRunLongFlow({ ...manual, workflowDefault: byAuthor, via: 'api', requested: { mode: 'ask' } })).toMatchObject({ ok: true, longFlow: null });
    expect(resolveRunLongFlow({ ...manual, workflowDefault: null, via: 'app', requested: SETTINGS })).toMatchObject({ longFlow: { enabledBy: MEMBER, source: 'start' } });
    expect(resolveRunLongFlow({ ...manual, workflowDefault: null, via: 'api', requested: SETTINGS })).toEqual({ ok: false, reason: 'api_token' });
    expect(resolveRunLongFlow({ ...manual, workflowDefault: null, via: 'agent', requested: SETTINGS })).toEqual({ ok: false, reason: 'agent' });
    // a service caller that does not say where the start came from never gets the default
    expect(resolveRunLongFlow({ ...manual, workflowDefault: byAuthor })).toMatchObject({ longFlow: null, note: 'not_in_app' });
    // a budget is required
    expect(resolveRunLongFlow({ ...manual, workflowDefault: null, via: 'app', requested: { mode: 'decide_and_report', planFirstAtStart: true } as never })).toMatchObject({ longFlow: null });
  });

  it('the step request carries the flow and takes "plan first" only once', () => {
    const lf = { settings: SETTINGS, enabledBy: MEMBER, via: 'app' as const, source: 'start' as const };
    expect(stepLongFlowRequest('run-1', lf, true)).toEqual({ settings: SETTINGS, enabledBy: MEMBER, via: 'app', flowId: 'run-1' });
    expect(stepLongFlowRequest('run-1', lf, false).settings).toMatchObject({ planFirstAtStart: false });
    expect(parseRunLongFlow({ ...lf, planStopClaimed: true })).toMatchObject({ planStopClaimed: true, enabledBy: MEMBER });
    expect(parseRunLongFlow({ settings: { mode: 'ask' } })).toBeNull();
    expect(parseRunLongFlow(null)).toBeNull();
  });
});

const graph: WorkflowGraph = {
  nodes: [
    { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
    { id: 'pick', kind: 'decision', label: 'Pick', position: { x: 0, y: 0 }, config: { question: 'Which?' } },
    { id: 'a', kind: 'end', label: 'Done A', position: { x: 0, y: 0 }, config: {} },
    { id: 'b', kind: 'end', label: 'Done B', position: { x: 0, y: 0 }, config: {} },
  ],
  edges: [
    { id: 'e0', source: 'start', target: 'pick' },
    { id: 'ea', source: 'pick', target: 'a', label: 'First' },
    { id: 'eb', source: 'pick', target: 'b', condition: 'true' },
  ],
};

describe('decision point graph rules', () => {
  it('its options are its outgoing edges, lettered in order; conditions are ignored', () => {
    expect(decisionOptions(graph, 'pick')).toEqual([
      { key: 'A', label: 'First', edgeId: 'ea', target: 'a' },
      { key: 'B', label: 'Done B', edgeId: 'eb', target: 'b' },
    ]);
    expect(classifyEdge(graph.edges[2]!, 'decision')).toEqual({ kind: 'option' });
    const idx = indexGraph(graph);
    expect(evaluateEdges(idx, 'pick', { output: { edgeId: 'eb' } }).states).toEqual({ ea: 'skipped', eb: 'taken' });
    expect(evaluateEdges(idx, 'pick', { output: {} }).states).toEqual({ ea: 'skipped', eb: 'skipped' });
  });

  it('validation: 2-6 options, labels and conditions are warnings, an agent or a step before', () => {
    const issues = validateGraph(graph);
    expect(issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(issues.map((i) => i.message)).toEqual(
      expect.arrayContaining([
        'Decision point "Pick": label this option; the next step\'s name is used',
        'Decision point "Pick": edge conditions are ignored; the chosen option decides the path',
        expect.stringContaining('no agent recommends an option'),
      ]),
    );
    const one = { ...graph, edges: graph.edges.filter((e) => e.id !== 'eb') };
    expect(validateGraph(one).some((i) => i.level === 'error' && i.nodeId === 'pick')).toBe(true);
  });

  it('a gate that becomes a decision point is a removed gate', () => {
    const gate: WorkflowGraph = { ...graph, nodes: graph.nodes.map((n) => (n.id === 'pick' ? { ...n, kind: 'approval', config: { approvers: 'starter' } } : n)) };
    expect(approvalChanges(gate, graph)).toEqual([{ nodeId: 'pick', label: 'Pick', change: 'removed', fields: [] }]);
    expect(approvalChanges(graph, gate)).toEqual([]);
  });

  it('reads the agent pick from its trailing JSON block, as data', () => {
    const options = decisionOptions(graph, 'pick');
    expect(parseRecommendation('Thinking…\n```json\n{"choice":"b","reason":"Cheaper"}\n```', options)).toEqual({ key: 'B', reason: 'Cheaper', impact: 'reversible' });
    expect(parseRecommendation('```json\n{"choice":"First","reason":"x","impact":"irreversible"}\n```', options)).toEqual({ key: 'A', reason: 'x', impact: 'irreversible' });
    expect(parseRecommendation('```json\n{"choice":"C","reason":"x"}\n```', options)).toBeNull();
    expect(parseRecommendation('```json\n{"choice":"A"}\n```', options)).toBeNull();
    expect(parseRecommendation('no json', options)).toBeNull();
  });
});
