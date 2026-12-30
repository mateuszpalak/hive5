import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { WorkflowNode } from '@hive/contracts';
import type { Approval, Catalog, RunDetail, RunStep } from '../types';

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/shell')),
  useSession: () => ({ user: { id: 'me' }, org: { id: 'org' }, hasRole: () => false }),
  useProviderNames: () => ({}),
  slotEntries: () => [],
  HandoffButton: () => <button>handoff</button>,
}));
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<object>()),
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
  useRouter: () => ({ history: { push: vi.fn() } }),
}));

const { RunOverview } = await import('./RunOverview');
const { attentionItems, runProgress } = await import('./run-attention');
const { outputFacts, readableResult } = await import('./step-output');

const AGENT_ID = '0b1f7a52-6f0c-4f0e-9a43-1f7c4b8f5d11';
const viewer = { userId: 'me', isAdmin: false };
const scrollTo = vi.fn();

beforeEach(() => {
  Element.prototype.scrollTo = scrollTo as unknown as typeof Element.prototype.scrollTo;
});
afterEach(() => {
  cleanup();
  scrollTo.mockClear();
});

const node = (id: string, kind: WorkflowNode['kind'], y: number, x = 0): WorkflowNode => ({ id, kind, label: `${id} step`, position: { x, y }, config: {} });

const graph: RunDetail['graph'] = {
  nodes: [node('start', 'start', 0), node('plan', 'agent', 1), node('build', 'agent', 2), node('gateA', 'approval', 3, -1), node('gateB', 'approval', 3, 1), node('end', 'end', 4)],
  edges: [
    ['start', 'plan'],
    ['plan', 'build'],
    ['build', 'gateA'],
    ['build', 'gateB'],
    ['gateA', 'end'],
    ['gateB', 'end'],
  ].map(([source, target], i) => ({ id: `e${i}`, source: source!, target: target! })),
};

const step = (nodeId: string, status: RunStep['status'], over: Partial<RunStep> = {}): RunStep =>
  ({
    id: `s-${nodeId}`,
    runId: 'r1',
    nodeId,
    nodeKind: graph.nodes.find((n) => n.id === nodeId)!.kind,
    attempt: 1,
    status,
    input: { agentId: AGENT_ID },
    output: null,
    log: '',
    error: null,
    meta: {},
    startedAt: '2026-12-28T10:00:00.000Z',
    finishedAt: '2026-12-28T10:05:00.000Z',
    ...over,
  }) as RunStep;

const gate = (nodeId: string): Approval =>
  ({
    id: `a-${nodeId}`,
    runId: 'r1',
    stepId: `s-${nodeId}`,
    nodeId,
    title: `${nodeId} approval`,
    criteria: '',
    approverIds: ['me'],
    mode: 'any',
    requiredArtifacts: [],
    status: 'pending',
    decisions: [],
    createdAt: '2026-12-28T10:05:00.000Z',
  }) as unknown as Approval;

function detailOf(status: RunDetail['run']['status'], steps: RunStep[], over: { run?: Partial<RunDetail['run']>; approvals?: Approval[] } = {}): RunDetail {
  return {
    run: {
      id: 'r1',
      workflowId: 'w1',
      workflowVersion: 1,
      status,
      context: {},
      startedBy: { kind: 'user', id: 'me' },
      startedAt: '2026-12-28T10:00:00.000Z',
      finishedAt: null,
      error: null,
      payer: { userId: 'me', rule: 'workflow' },
      steps,
      ...over.run,
    },
    graph,
    approvals: over.approvals ?? [],
    artifacts: [],
  } as unknown as RunDetail;
}

const catalog = {
  members: [
    { id: 'me', name: 'Me' },
    { id: 'bea', name: 'Bea' },
  ],
  agents: [],
  actions: [],
} as unknown as Catalog;

const page = (detail: RunDetail, linkedNode?: string) => (
  <QueryClientProvider client={new QueryClient()}>
    <RunOverview detail={detail} catalog={catalog} items={attentionItems(detail, viewer)} waitingForYou={new Set()} linkedNode={linkedNode} />
  </QueryClientProvider>
);
const show = (detail: RunDetail, linkedNode?: string) => render(page(detail, linkedNode));

const now = () => within(screen.getByTestId('run-now'));
const headline = () => now().getAllByRole('heading', { level: 2 })[0]!.textContent;
const planned = step('plan', 'succeeded', { output: { result: 'The plan is ready.', agentRunId: AGENT_ID, agentName: 'Planner' } });
const built = step('build', 'succeeded', { output: { result: 'Built it.' } });
const bothGates = () => detailOf('blocked', [planned, built, step('gateA', 'blocked'), step('gateB', 'blocked')], { approvals: [gate('gateA'), gate('gateB')] });
const holdButtons = () => screen.queryAllByRole('button', { name: /Przytrzymaj, aby zatwierdzić/ });

describe('the run page opens on what is needed (PLQ-906)', () => {
  it('puts the gate decision under the headline, before the result and the steps', () => {
    show(detailOf('blocked', [planned, built, step('gateA', 'blocked')], { approvals: [gate('gateA')] }));
    expect(headline()).toBe('„gateA approval” czeka na Twoją decyzję');
    expect(now().getByRole('button', { name: /Przytrzymaj, aby zatwierdzić/ })).toBeTruthy();
    const result = screen.getByTestId('run-result');
    expect(screen.getByTestId('run-now').compareDocumentPosition(result) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(result.textContent).toContain('Built it.');
  });

  it('shows one decision at a time, so a shortcut can never approve two gates, and lists the other one', () => {
    show(bothGates());
    expect(holdButtons()).toHaveLength(1);
    expect(now().getByText('gateB approval')).toBeTruthy();
    fireEvent.click(now().getByRole('button', { name: /gateB approval/ }));
    expect(headline()).toContain('gateB approval');
    expect(holdButtons()).toHaveLength(1);
  });

  it('opens on the gate the link names', () => {
    show(bothGates(), 'gateB');
    expect(headline()).toContain('gateB approval');
  });

  it('does not move to another decision while the shown one still waits', () => {
    const only = detailOf('blocked', [planned, built, step('gateB', 'blocked')], { approvals: [gate('gateB')] });
    const view = show(only);
    view.rerender(page(bothGates()));
    expect(headline()).toContain('gateB approval');
  });

  it('opens a finished step from a link inside the list and scrolls the page to it', () => {
    show(bothGates(), 'plan');
    expect(within(screen.getByTestId('step-row-plan')).getByText('The plan is ready.')).toBeTruthy();
    expect(scrollTo).toHaveBeenCalled();
  });

  it('shows the fix of a step blocked on the payer, and keeps its ids inside closed folds', () => {
    show(detailOf('blocked', [planned, step('build', 'blocked', { output: { payerBlocked: 'no_account', payerId: 'me', payerProvider: 'claude', agentRunId: AGENT_ID } })]));
    expect(headline()).toContain('tylko Ty możesz go odblokować');
    expect(now().getByRole('button', { name: 'Połącz konto' })).toBeTruthy();
    expect(screen.queryAllByText(new RegExp(AGENT_ID))).toHaveLength(0);
    fireEvent.click(now().getByRole('button', { name: /Szczegóły techniczne/ }));
    expect(now().getAllByText(new RegExp(AGENT_ID)).length).toBeGreaterThan(0);
  });

  it('says why a run failed once, and keeps a run error no step explains', () => {
    const failed = step('build', 'failed', { error: 'Tests failed' });
    show(detailOf('failed', [planned, failed], { run: { error: 'build step: Tests failed' } }));
    expect(screen.getAllByText(/Tests failed/)).toHaveLength(1);
    cleanup();
    show(detailOf('failed', [planned], { run: { error: 'The project was archived' } }));
    expect(now().getByText('The project was archived')).toBeTruthy();
  });

  it('keeps the error of a second failed step visible without opening it', () => {
    show(detailOf('failed', [step('plan', 'failed', { error: 'First' }), step('build', 'failed', { error: 'Second' })]));
    expect(now().getByText('First')).toBeTruthy();
    expect(now().getByText('Second')).toBeTruthy();
  });
});

describe('technical details and time of a step (D209)', () => {
  const technical = () => now().getByRole('button', { name: /Szczegóły techniczne/ });

  it('puts log, output and input behind one closed fold, and the error outside it', () => {
    show(detailOf('failed', [planned, step('build', 'failed', { error: 'Tests failed', log: 'one\ntwo', output: { ref: 'x' } })]));
    expect(now().getByText('Tests failed')).toBeTruthy();
    expect(technical().getAttribute('aria-expanded')).toBe('false');
    expect(technical().textContent).toContain('2 wiersze logu');
    expect(now().queryByText('Log kroku')).toBeNull();
    fireEvent.click(technical());
    for (const part of ['Log kroku', 'Surowe dane wyjściowe (JSON)', 'Surowe dane wejściowe (JSON)']) expect(now().getByText(part)).toBeTruthy();
  });

  it('is open while the step writes its log', () => {
    show(detailOf('running', [step('plan', 'running', { log: 'working' })]), 'plan');
    expect(within(screen.getByTestId('step-row-plan')).getByText('Log kroku')).toBeTruthy();
  });

  it('does not repeat the time of the newest attempt, and tells the time of an earlier one', () => {
    const first = step('plan', 'failed', { id: 's-first', attempt: 1, finishedAt: '2026-12-28T10:02:00.000Z' });
    show(detailOf('succeeded', [first, step('plan', 'succeeded', { attempt: 2 })]), 'plan');
    const row = within(screen.getByTestId('step-row-plan'));
    expect(row.getAllByText('5 min 0 s')).toHaveLength(1);
    expect(row.queryByText('2 min 0 s')).toBeNull();
    fireEvent.click(row.getByRole('button', { name: /^#1/ }));
    expect(row.getByText('2 min 0 s')).toBeTruthy();
  });
});

describe('the step list (PLQ-906)', () => {
  it('names who else pays for an agent step, the person who accepted a handoff included', () => {
    show(detailOf('running', [planned, step('build', 'running')], { run: { stepPayers: { build: 'bea' } } }));
    expect(screen.getByTestId('step-row-plan').textContent).not.toContain('płaci');
    expect(screen.getByTestId('step-row-build').textContent).toContain('płaci: Bea');
    expect(screen.getByTestId('step-row-gateA').textContent).not.toContain('płaci');
  });

  it('leaves out start and end and follows the order of the workflow', () => {
    show(bothGates());
    expect(screen.getAllByTestId(/^step-row-/).map((r) => r.dataset['testid'])).toEqual(['step-row-plan', 'step-row-build', 'step-row-gateA', 'step-row-gateB']);
  });
});

describe('run state helpers', () => {
  it('puts what waits for the viewer first and asks for nothing in an ended run', () => {
    const other = { ...gate('gateA'), approverIds: ['bea'] };
    const detail = detailOf('blocked', [planned, built, step('gateA', 'blocked'), step('gateB', 'blocked')], { approvals: [other, gate('gateB')] });
    expect(attentionItems(detail, viewer).map((i) => [i.node.id, i.mine])).toEqual([
      ['gateB', true],
      ['gateA', false],
    ]);
    expect(attentionItems({ ...detail, run: { ...detail.run, status: 'cancelled' } }, viewer)).toEqual([]);
    expect(runProgress(detail)).toMatchObject({ done: 2, total: 4 });
  });

  it('shows plain facts of an output, never ids or nested data', () => {
    expect(outputFacts({ agentRunId: AGENT_ID, ref: AGENT_ID, passed: true, prUrl: 'https://example.com/pr/1', nested: { a: 1 }, result: 'text' })).toEqual([
      { name: 'passed', value: true },
      { name: 'prUrl', value: 'https://example.com/pr/1' },
    ]);
    expect(readableResult({ result: 'Done.\n\n```json\n{"passed":true}\n```' })).toBe('Done.');
    expect(readableResult({ result: '```json\n{"passed":true}\n```' })).toContain('passed');
  });
});
