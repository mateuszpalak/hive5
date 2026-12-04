import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DEFAULT_FLOW_BUDGET, type WorkflowGraph, type WorkflowLongFlowDefault } from '@hive/contracts';
import type { RunStep, RunView } from './types';

/** PLQ-561 (D57) part 5: the decision point and "Decide and report" in the workflows UI. */

const mutateAsync = vi.fn(async () => ({}));
vi.mock('./api', () => ({
  useChooseOption: () => ({ mutateAsync, isPending: false }),
  useSetWorkflowLongFlow: () => ({ mutateAsync, isPending: false }),
  useProviders: () => ({ data: [] }),
}));
let admin = false;
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<typeof import('@/lib/shortcuts')>('@/lib/shortcuts')),
  ...(await vi.importActual<typeof import('@/app/DecideAndReport')>('@/app/DecideAndReport')),
  ...(await vi.importActual<object>('@/app/decide-and-report.messages')),
  useSession: () => ({ user: { id: 'u1' }, hasRole: () => admin }),
  RunnerSelect: () => null,
  ServerSandboxWarning: () => null,
}));

const { setLocalePreference } = await import('@/lib/i18n');
const { DecisionBox, decisionStepView } = await import('./DecisionBox');
const { longFlowDraft, longFlowSettingsOf, LongFlowDialog } = await import('./LongFlowSettings');
const { startLongFlow } = await import('./StartRunDialog');
const { decisionOptions, defaultNode, edgeKind, edgeLabel, graphToFlow } = await import('./graph-utils');
const { NODE_KIND_META, PALETTE } = await import('./meta');
const { EdgeConfigPanel, NodeConfigPanel } = await import('./ConfigPanel');

// the strings below are the English ones (the test setup runs in Polish)
beforeAll(() => setLocalePreference('en'));
afterAll(() => setLocalePreference('pl'));

afterEach(() => {
  cleanup();
  mutateAsync.mockClear();
  admin = false;
});

const SETTINGS = { mode: 'decide_and_report', budget: { ...DEFAULT_FLOW_BUDGET }, toolApprovalPolicy: 'wait', planFirstAtStart: true, resumeAfterReset: false } as const;

const graph: WorkflowGraph = {
  nodes: [
    { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
    { id: 'pick', kind: 'decision', label: 'Pick', position: { x: 0, y: 120 }, config: { question: 'Which?' } },
    { id: 'a', kind: 'end', label: 'Done A', position: { x: -120, y: 260 }, config: {} },
    { id: 'b', kind: 'end', label: 'Done B', position: { x: 120, y: 260 }, config: {} },
  ],
  edges: [
    { id: 'e0', source: 'start', target: 'pick' },
    { id: 'ea', source: 'pick', target: 'a', label: 'Simple' },
    { id: 'eb', source: 'pick', target: 'b' },
  ],
};

describe('decision point in the editor', () => {
  it('is in the palette with a neutral chip (not the gate honey, not amber)', () => {
    expect(PALETTE).toContain('decision');
    expect(NODE_KIND_META.decision.chip).not.toMatch(/accent|waiting|warning/);
    expect(defaultNode('decision', 'decision', { x: 0, y: 0 }).config).toEqual({ question: '' });
  });

  it('its outgoing edges are options, lettered like the server does', () => {
    expect(edgeKind({ condition: 'reject' }, 'decision')).toBe('option');
    expect(edgeLabel(graph.edges[1]!, 'decision')).toBe('Simple');
    expect(edgeLabel(graph.edges[2]!, 'decision')).toBe('Option');
    expect(decisionOptions(graph, 'pick')).toEqual([
      { key: 'A', label: 'Simple', edgeId: 'ea', target: 'a' },
      { key: 'B', label: 'Done B', edgeId: 'eb', target: 'b' },
    ]);
  });

  it('the node inspector asks for the question and the recommending agent; it says it is not a gate', () => {
    const node = graphToFlow(graph).nodes.find((n) => n.id === 'pick')!;
    const onChange = vi.fn();
    render(
      <NodeConfigPanel
        node={node}
        catalog={{ agents: [{ id: 'ag1', slug: 'planner', name: 'Planner', avatar: null, role: '', status: 'idle' }], members: [], actions: [] }}
        nodeIds={['start', 'pick', 'a', 'b']}
        incomingCount={1}
        onChange={onChange}
        onDelete={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText(/This is not an approval gate/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Agent that recommends'), { target: { value: 'planner' } });
    expect(onChange).toHaveBeenLastCalledWith({ config: { question: 'Which?', agentSlug: 'planner' } });
  });

  it('an option edge has a name, not a condition', () => {
    const edge = graphToFlow(graph).edges.find((e) => e.id === 'eb')!;
    render(<EdgeConfigPanel edge={edge} sourceKind="decision" onChange={() => {}} onDelete={() => {}} onClose={() => {}} />);
    expect(screen.getByLabelText('Option name')).toBeTruthy();
    expect(screen.queryByText('When to go on')).toBeNull();
  });
});

describe('"Decide and report" settings', () => {
  it('pre-fills the D57 budget with "plan first" on, sends ask when off and nothing when a limit is out of bounds', () => {
    const off = longFlowDraft(null);
    expect(off).toMatchObject({ on: false, toolApprovalPolicy: 'wait', planFirst: true });
    expect(longFlowSettingsOf(off)).toEqual({ mode: 'ask' });
    expect(longFlowSettingsOf({ ...off, on: true })).toEqual(SETTINGS);
    expect(longFlowSettingsOf({ ...off, on: true, budget: { ...off.budget, maxRuns: '0' } })).toBeNull();
  });

  it('a start keeps the default (sends nothing), switches it off, or switches it on', () => {
    const workflowDefault: WorkflowLongFlowDefault = { settings: SETTINGS, setBy: 'u1', setAt: '2026-12-03T00:00:00.000Z' };
    expect(startLongFlow(longFlowDraft(SETTINGS), workflowDefault)).toBeUndefined();
    expect(startLongFlow(longFlowDraft(null), workflowDefault)).toEqual({ mode: 'ask' });
    expect(startLongFlow(longFlowDraft(null), null)).toBeUndefined();
    expect(startLongFlow({ ...longFlowDraft(null), on: true }, null)).toEqual(SETTINGS);
    expect(startLongFlow({ ...longFlowDraft(SETTINGS), planFirst: false }, workflowDefault)).toEqual({ ...SETTINGS, planFirstAtStart: false });
  });

  it('the workflow default uses the shared form; it is read only for someone who is not the author or an admin', () => {
    const workflowDefault: WorkflowLongFlowDefault = { settings: { ...SETTINGS, planFirstAtStart: false }, setBy: 'u1', setAt: '2026-12-03T00:00:00.000Z' };
    const { unmount } = render(<LongFlowDialog open onClose={() => {}} workflowId="w1" current={workflowDefault} canEdit />);
    expect(screen.getByText('Agent runs')).toBeTruthy();
    expect(screen.getByText('Plan first (one approval at the start), then no stops?')).toBeTruthy();
    expect((screen.getByLabelText('No') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByLabelText('Yes, plan first'));
    fireEvent.click(screen.getByRole('checkbox', { name: /Resume after the limit renews/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(mutateAsync).toHaveBeenCalledWith({ ...SETTINGS, resumeAfterReset: true });
    unmount();
    render(<LongFlowDialog open onClose={() => {}} workflowId="w1" current={workflowDefault} canEdit={false} />);
    expect((screen.getByRole('switch', { name: 'Decide and report' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText('Agent runs') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});

const run = { id: 'r1', status: 'blocked', startedBy: { kind: 'user', id: 'u1' } } as unknown as RunView;
const stepWith = (output: Record<string, unknown>, status: RunStep['status'] = 'blocked') => ({ id: 's1', nodeId: 'pick', status, attempt: 1, output }) as unknown as RunStep;
const waitingOutput = {
  question: 'Which?',
  mode: 'ask',
  waiting: true,
  options: [
    { key: 'A', label: 'Simple', edgeId: 'ea' },
    { key: 'B', label: 'Done B', edgeId: 'eb' },
  ],
  agentName: 'Planner',
  recommendation: { key: 'B', label: 'Done B', reason: 'Safer', impact: 'reversible' },
};

describe('decision point on the run page', () => {
  it('reads the step output', () => {
    expect(decisionStepView(waitingOutput)).toMatchObject({ waiting: true, recommendation: { key: 'B', reason: 'Safer', irreversible: false }, choice: null });
    expect(decisionStepView({ ...waitingOutput, waiting: false, choice: 'B', decidedBy: 'agent', reason: 'Safer', mode: 'decide_and_report' })).toMatchObject({
      waiting: false,
      mode: 'decide_and_report',
      choice: { key: 'B', by: 'agent', name: 'Planner', reason: 'Safer' },
    });
    expect(decisionStepView({ result: 'x' })).toBeNull();
  });

  it('the run principal picks an option and chooses it; the recommendation is a chip, never preselected', async () => {
    render(<DecisionBox runId="r1" nodeId="pick" step={stepWith(waitingOutput)} run={run} current />);
    expect(screen.getByText('Waiting for your choice')).toBeTruthy();
    expect(screen.getByText('Recommended')).toBeTruthy();
    const choose = screen.getByRole('button', { name: 'Pick an option' }) as HTMLButtonElement;
    expect(choose.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Simple/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose A' }));
    await Promise.resolve();
    expect(mutateAsync).toHaveBeenCalledWith({ nodeId: 'pick', key: 'A' });
  });

  it('someone else sees who chooses; an agent decision says it can be changed, never "approved"', () => {
    const other = { ...run, startedBy: { kind: 'user', id: 'u2' } } as unknown as RunView;
    render(<DecisionBox runId="r1" nodeId="pick" step={stepWith(waitingOutput)} run={other} current />);
    expect(screen.getByText('The person who started the run or an admin chooses.')).toBeTruthy();
    cleanup();
    render(
      <DecisionBox
        runId="r1"
        nodeId="pick"
        step={stepWith({ ...waitingOutput, waiting: false, choice: 'B', decidedBy: 'agent', reason: 'Safer', mode: 'decide_and_report' }, 'succeeded')}
        run={other}
        current
      />,
    );
    expect(screen.getByText('Planner chose B (recommended); it can be changed')).toBeTruthy();
    expect(screen.queryByText(/approved/i)).toBeNull();
  });

  it('PLQ-561 part 6: points to "Change to…" in Agent decisions; a revision says which choice it replaced', () => {
    render(
      <DecisionBox
        runId="r1"
        nodeId="pick"
        step={stepWith({ ...waitingOutput, waiting: false, choice: 'B', decidedBy: 'agent', reason: 'Safer', mode: 'decide_and_report' }, 'succeeded')}
        run={run}
        current
      />,
    );
    expect(screen.getByText(/use "Change to…" in "Agent decisions": a revision run starts from this step/)).toBeTruthy();
    cleanup();
    render(
      <DecisionBox
        runId="r1"
        nodeId="pick"
        step={stepWith({ ...waitingOutput, waiting: false, choice: 'A', decidedBy: 'person', decidedByName: 'Bob', previousChoice: 'B', revisionOf: 'r0' }, 'succeeded')}
        run={run}
        current
      />,
    );
    expect(screen.getByText('Bob chose A')).toBeTruthy();
    expect(screen.getByText(/Changed from B for this revision/)).toBeTruthy();
  });
});
