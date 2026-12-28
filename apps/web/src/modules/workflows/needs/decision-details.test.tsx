import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DashboardDecision } from '@hive/contracts';

const server = vi.hoisted(() => ({ run: {} as object, pack: null as object | null, asked: [] as string[] }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/shell')),
  api: {
    get: async (url: string) => {
      server.asked.push(url);
      if (url.endsWith('/evidence')) return { pack: server.pack };
      if (url.includes('/runs/')) return server.run;
      return { members: [{ id: 'me', name: 'Me' }], agents: [], actions: [], remoteAgents: [] };
    },
  },
  useWsEvent: () => {},
  useWsTopic: () => {},
  useSession: () => ({ user: { id: 'me' }, org: { id: 'org' }, hasRole: () => true }),
  slotEntries: () => [{}],
  ModuleSlot: ({ name, props }: { name: string; props: object }) => <div data-testid={name}>{JSON.stringify(props)}</div>,
}));

const { WorkflowDecisionDetailsSlot } = await import('./DecisionDetails');

const step = (nodeId: string, over: object = {}) => ({ id: `s-${nodeId}`, nodeId, status: 'succeeded', attempt: 1, output: null, input: {}, meta: {}, startedAt: '2026-12-28T10:00:00Z', ...over });

const run = (over: object = {}) => ({
  run: {
    id: 'r1',
    workflowName: 'Delivery',
    status: 'blocked',
    context: { task: { title: 'Export orders' } },
    payer: { userId: 'me' },
    startedBy: { kind: 'user', id: 'me' },
    steps: [
      step('plan', { output: { agentRunId: 'ar-old' }, startedAt: '2026-12-28T09:00:00Z' }),
      step('build', { output: { agentRunId: 'ar-new' } }),
      step('gate', { status: 'blocked', review: { reason: 'Effect not confirmed', requestedAt: '2026-12-28T10:00:00Z' } }),
    ],
  },
  graph: {
    nodes: ['plan', 'build']
      .map((id) => ({ id, kind: 'agent', label: id, position: { x: 0, y: 0 }, config: {} }))
      .concat([{ id: 'gate', kind: 'approval', label: 'Release', position: { x: 0, y: 0 }, config: {} }]),
    edges: [],
  },
  approvals: [{ id: 'a1', stepId: 's-gate', nodeId: 'gate', title: 'Release', criteria: 'The export works', approverIds: ['me'], requiredArtifacts: [], status: 'pending', decisions: [] }],
  artifacts: [{ id: 'art', name: 'prd', title: 'Requirements', body: '# PRD', docId: null, nodeId: 'plan' }],
  gateAccess: { a1: { canDecide: true } },
  ...over,
});

const show = (kind: DashboardDecision['kind'], ref: Record<string, string> = { runId: 'r1', nodeId: 'gate' }) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WorkflowDecisionDetailsSlot decision={{ kind, ref }} />
    </QueryClientProvider>,
  );

beforeEach(() => {
  server.run = run();
  server.pack = null;
  server.asked = [];
});
afterEach(cleanup);

describe('details of a workflow item (PLQ-915)', () => {
  it('shows what a gate asks, who pays, the documents and the newest changes, with nothing to decide (D7)', async () => {
    show('workflow_gate');
    const view = await screen.findByTestId('workflow-decision-details');
    expect(await screen.findByTestId('workflow.run.diff')).toHaveProperty('textContent', JSON.stringify({ agentRunIds: ['ar-new', 'ar-old'] }));
    for (const text of ['Export orders', 'Delivery', 'Release', 'Ty', 'The export works', 'Requirements', 'Ryzyka']) expect(view.textContent).toContain(text);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Requirements']);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('shows the evidence without the button that adds a proof, with the diff of its result', async () => {
    const criterion = { key: 'k', id: 'AC-1', text: 'Ten rows', status: 'claimed', source: 'agent', outdated: false, ciCheck: null, entries: [], browserChecks: [] };
    server.pack = {
      runId: 'r1',
      document: { name: 'prd', state: 'approved', approvedAt: null, changedAfterApproval: false },
      version: { id: 'v', number: 2, agentRunId: 'ar-2', commitSha: 'c', createdAt: '2026-12-28T10:00:00Z' },
      criteria: [criterion],
      duplicateIds: [],
      removed: [],
      unmatched: [],
      risks: [{ text: 'Slow networks', from: 'QA' }],
      summary: { total: 1, proven: 0, claimed: 1, failed: 0, notChecked: 0 },
      ci: { state: 'not_used', error: null },
      canAdd: true,
    };
    show('workflow_gate');
    const pack = await screen.findByTestId('evidence-pack');
    expect(pack.textContent).toContain('Ten rows');
    expect(pack.textContent).toContain('Slow networks');
    expect(screen.queryByRole('button', { name: /AC-1/ })).toBeNull();
    expect(screen.getByTestId('workflow.run.diff').textContent).toContain('ar-2');
  });

  it('shows why a step has to be checked', async () => {
    show('workflow_review');
    expect(await screen.findByText('Effect not confirmed')).toBeTruthy();
  });

  it('asks for nothing more when the server hides the content of the run (D66)', async () => {
    server.run = { ...run({ approvals: [], artifacts: [], restricted: true }) };
    show('workflow_review');
    expect((await screen.findByTestId('workflow-decision-details')).textContent).toContain('Delivery');
    expect(screen.queryByTestId('workflow.run.diff')).toBeNull();
    expect(server.asked.some((url) => url.endsWith('/evidence'))).toBe(false);
  });

  it('leaves the items of other modules to them', () => {
    expect(show('tool_approval', { runId: 'ar1' }).container.textContent).toBe('');
    expect(show('flow_budget', { runId: 'ar1' }).container.textContent).toBe('');
  });
});
