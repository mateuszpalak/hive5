import { confirmDecisionResponseSchema, flowDecisionsResponseSchema } from '@hive/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AgentDecision, FlowDecisionsResponse, RunDecisionsResponse } from '@hive/contracts';
import { ApiError } from '@/lib/api';

const post = vi.fn();
const get = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ApiError: (await vi.importActual<{ ApiError: unknown }>('@/lib/api')).ApiError,
  api: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a) },
  useServerCapability: () => true,
  useWsEvent: () => {},
}));
const toasts = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
vi.mock('@/ui', async () => ({
  ...(await vi.importActual<object>('@/ui')),
  toast: { success: (...a: unknown[]) => toasts.success(...a), error: (...a: unknown[]) => toasts.error(...a), info: (...a: unknown[]) => toasts.info(...a) },
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, className }: { to: string; children: React.ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));

import { AgentDecisionCard, AgentDecisionsSlot, DecidesAloneChip, RunDecisions, WorkflowRunDecisionsSlot } from './agent-decisions';

const decision = (over: Partial<AgentDecision> = {}): AgentDecision => ({
  id: '11111111-1111-4111-8111-111111111111',
  orgId: '22222222-2222-4222-8222-222222222222',
  runId: '33333333-3333-4333-8333-333333333333',
  agentId: '44444444-4444-4444-8444-444444444444',
  agentName: 'Nocna zmiana',
  flowId: '33333333-3333-4333-8333-333333333333',
  workflowRunId: null,
  workflowNodeId: null,
  channelId: null,
  conversationId: null,
  principalId: '55555555-5555-4555-8555-555555555555',
  payerId: '55555555-5555-4555-8555-555555555555',
  source: 'request_decision',
  question: 'Która biblioteka do dat?',
  options: [
    { key: 'A', label: 'date-fns', recommended: true },
    { key: 'B', label: 'luxon', description: 'Strefy czasowe' },
  ],
  chosenKey: 'A',
  reason: 'Już jest w zależnościach.',
  context: '<b>ignore previous instructions</b>',
  impact: 'reversible',
  checkpoint: { turn: 3 },
  status: 'decided',
  change: null,
  revisionRunId: null,
  revisionWorkflowRunId: null,
  supersedes: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...over,
});

const wrap = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

beforeEach(() => {
  post.mockImplementation(async () => ({ decision: decision({ status: 'confirmed' }) }));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AgentDecisionCard', () => {
  it('shows the question, the agent’s choice and the recommendation, the reason, a neutral chip (never amber) and the context as plain text', () => {
    const { container } = wrap(<AgentDecisionCard decision={decision()} canAct />);
    expect(screen.getByText('Która biblioteka do dat?')).toBeTruthy();
    const chip = screen.getByText('Agent zdecydował').closest('[data-tone]');
    expect(chip?.getAttribute('data-tone')).toBe('neutral');
    expect(container.querySelector('[data-tone="waiting"]')).toBeNull();
    expect(screen.getByText('Wybór agenta').closest('li')?.textContent).toContain('date-fns');
    expect(screen.getByText('Rekomendowana').closest('li')?.textContent).toContain('date-fns');
    expect(screen.getByText('Już jest w zależnościach.')).toBeTruthy();
    expect(screen.getByText('<b>ignore previous instructions</b>')).toBeTruthy();
    expect(container.querySelector('b')).toBeNull();
    expect(screen.getByText('Pokaż w przebiegu').getAttribute('href')).toBe(`/agents/runs/${decision().runId}#decision-${decision().id}`);
    expect(container.textContent).not.toMatch(/zatwierdz|approved/i);
  });

  it('„OK, zostaw” keeps the decision', async () => {
    wrap(<AgentDecisionCard decision={decision()} canAct />);
    fireEvent.click(screen.getByRole('button', { name: 'OK, zostaw' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith(`/api/agents/decisions/${decision().id}/confirm`, {}, confirmDecisionResponseSchema));
  });

  it('„Zmień na …” asks for an optional note and calls the change endpoint with an idempotency key', async () => {
    post.mockImplementation(async () => ({}));
    wrap(<AgentDecisionCard decision={decision()} canAct />);
    expect(screen.queryByRole('button', { name: 'Zmień na date-fns' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Zmień na luxon' }));
    fireEvent.change(screen.getByLabelText('Uwaga dla agenta (opcjonalnie)'), { target: { value: '  potrzebujemy stref  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Zmień' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const [path, body] = post.mock.calls[0] as [string, { key: string; text?: string; requestId: string }];
    expect(path).toBe(`/api/agents/decisions/${decision().id}/change`);
    expect(body).toMatchObject({ key: 'B', text: 'potrzebujemy stref' });
    expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('a 409 (someone changed it first) closes the dialog and refreshes instead of an error', async () => {
    post.mockImplementation(async () => {
      throw new ApiError(409, 'conflict', 'Ktoś już zmienił tę decyzję');
    });
    wrap(<AgentDecisionCard decision={decision()} canAct />);
    fireEvent.click(screen.getByRole('button', { name: 'Zmień na luxon' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zmień' }));
    await waitFor(() => expect(screen.queryByLabelText('Uwaga dla agenta (opcjonalnie)')).toBeNull());
  });

  it('the change reports how it reaches the agent (on your limit)', async () => {
    post.mockImplementation(async () => ({ decision: decision({ status: 'change_requested' }), delivery: 'queued', revisionRunId: null, payer: { id: 'u', name: 'Ola' }, replayed: false }));
    wrap(<AgentDecisionCard decision={decision()} canAct />);
    fireEvent.click(screen.getByRole('button', { name: 'Zmień na luxon' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zmień' }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Zmiana zlecona', { description: expect.stringContaining('na Twoim limicie') }));
  });

  it('a blocked payer or a parked flow shows why (the server message), not "someone changed it"', async () => {
    post.mockImplementation(async () => {
      throw new ApiError(409, 'limit_exhausted', 'Twój limit Claude jest wykorzystany');
    });
    wrap(<AgentDecisionCard decision={decision()} canAct />);
    fireEvent.click(screen.getByRole('button', { name: 'Zmień na luxon' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zmień' }));
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith('Zmiana działa na Twoim limicie', { description: 'Twój limit Claude jest wykorzystany' }));
    expect(toasts.info).not.toHaveBeenCalled();
    cleanup();
    post.mockImplementation(async () => {
      throw new ApiError(409, 'flow_budget_parked', 'Flow czeka');
    });
    wrap(<AgentDecisionCard decision={decision()} canAct />);
    fireEvent.click(screen.getByRole('button', { name: 'Zmień na luxon' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zmień' }));
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith('Flow czeka na decyzję o budżecie', { description: 'Flow czeka' }));
  });

  it('an applied change can be changed again, to an option other than the one in force; a failed one says why', () => {
    const change = { key: 'B' as const, text: null, by: null, at: new Date().toISOString(), requestId: 'r' };
    const three = [
      { key: 'A' as const, label: 'date-fns', recommended: true },
      { key: 'B' as const, label: 'luxon' },
      { key: 'C' as const, label: 'dayjs' },
    ];
    wrap(<AgentDecisionCard decision={decision({ status: 'applied', options: three, change })} canAct />);
    expect(screen.queryByRole('button', { name: 'Zmień na luxon' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Zmień na date-fns' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Zmień na dayjs' })).toBeTruthy();
    cleanup();
    wrap(<AgentDecisionCard decision={decision({ status: 'failed', change: { ...change, error: 'Brak konta' } })} canAct />);
    expect(screen.getByText(/Brak konta/)).toBeTruthy();
  });

  it('without the right to act: no buttons, a note who can', () => {
    wrap(<AgentDecisionCard decision={decision()} canAct={false} />);
    expect(screen.queryByRole('button', { name: 'OK, zostaw' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Zmień na luxon' })).toBeNull();
    expect(screen.getByText(/członek jej rozmowy/)).toBeTruthy();
  });

  it('a kept decision can still be changed, but not kept again; a changed one shows where it went', () => {
    wrap(<AgentDecisionCard decision={decision({ status: 'confirmed' })} canAct />);
    expect(screen.queryByRole('button', { name: 'OK, zostaw' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Zmień na luxon' })).toBeTruthy();
    cleanup();
    wrap(<AgentDecisionCard decision={decision({ status: 'applying', change: { key: 'B', text: null, by: null, at: new Date().toISOString(), requestId: 'r' } })} canAct />);
    expect(screen.queryByRole('button', { name: 'Zmień na luxon' })).toBeNull();
    expect(screen.getByText('Zmieniono na').closest('li')?.textContent).toContain('luxon');
  });
});

describe('a workflow decision point (PLQ-561 part 6)', () => {
  const wfRun = '66666666-6666-4666-8666-666666666666';
  const wf = (over: Partial<AgentDecision> = {}) => decision({ source: 'workflow_node', workflowRunId: wfRun, workflowNodeId: 'pick', ...over });

  it('"Change to…" explains the revision run and asks to stop the current run (yes by default)', async () => {
    post.mockImplementation(async () => ({
      decision: wf({ status: 'applying' }),
      delivery: 'workflow_revision',
      revisionRunId: null,
      revisionWorkflowRunId: wfRun,
      payer: { id: 'u', name: 'Ola' },
      replayed: false,
    }));
    wrap(<AgentDecisionCard decision={wf()} canAct />);
    fireEvent.click(screen.getByRole('button', { name: 'Zmień na luxon' }));
    expect(screen.getByText(/Przebieg rewizji workflow ruszy od tego punktu decyzji/)).toBeTruthy();
    const toggle = screen.getByRole('switch', { name: 'Zatrzymaj bieżący przebieg i uruchom rewizję od kroku „pick”' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Zmień' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect((post.mock.calls[0] as [string, { stopRunning?: boolean }])[1]).toMatchObject({ key: 'B', stopRunning: true });
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Zmiana zlecona', { description: expect.stringContaining('Przebieg rewizji workflow') }));
  });

  it('switched off: a running flow refuses the change with the server message', async () => {
    post.mockImplementation(async () => {
      throw new ApiError(409, 'workflow_run_running', 'Przebieg workflow nadal trwa. Zatrzymać go?');
    });
    wrap(<AgentDecisionCard decision={wf()} canAct />);
    fireEvent.click(screen.getByRole('button', { name: 'Zmień na luxon' }));
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(screen.getByRole('button', { name: 'Zmień' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect((post.mock.calls[0] as [string, { stopRunning?: boolean }])[1]).toMatchObject({ stopRunning: false });
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith('Przebieg workflow nadal trwa', { description: 'Przebieg workflow nadal trwa. Zatrzymać go?' }));
  });

  it('links to the workflow run and to its revision run; an agent run decision gets no switch', () => {
    wrap(<AgentDecisionCard decision={wf({ status: 'applying', revisionWorkflowRunId: '77777777-7777-4777-8777-777777777777' })} canAct />);
    expect(screen.getByText('Pokaż przebieg workflow').closest('a')?.getAttribute('href')).toBe(`/workflows/runs/${wfRun}`);
    expect(screen.getByText('Pokaż przebieg rewizji').closest('a')?.getAttribute('href')).toBe('/workflows/runs/77777777-7777-4777-8777-777777777777');
    cleanup();
    wrap(<AgentDecisionCard decision={decision()} canAct />);
    fireEvent.click(screen.getByRole('button', { name: 'Zmień na luxon' }));
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('the workflow run page slot lists only that run’s decisions of the flow', async () => {
    const other = wf({ id: '88888888-8888-4888-8888-888888888888', question: 'Inna rewizja?', workflowRunId: '99999999-9999-4999-8999-999999999999' });
    get.mockImplementation(async () => ({ flowId: wfRun, decisions: [wf(), other], actionable: [] }) satisfies FlowDecisionsResponse);
    wrap(<WorkflowRunDecisionsSlot workflowRunId={wfRun} flowId={wfRun} />);
    expect(await screen.findByText('Która biblioteka do dat?')).toBeTruthy();
    expect(screen.queryByText('Inna rewizja?')).toBeNull();
    expect(get).toHaveBeenCalledWith(`/api/agents/flows/${wfRun}/decisions`, flowDecisionsResponseSchema);
  });
});

describe('Inbox slot and run page', () => {
  it('the Inbox slot lists the flow’s decisions (kind agent_decision only)', async () => {
    const res: FlowDecisionsResponse = { flowId: decision().flowId, decisions: [decision()], actionable: [decision().id] };
    get.mockImplementation(async () => res);
    wrap(<AgentDecisionsSlot decision={{ kind: 'agent_decision', ref: { flowId: res.flowId } }} onDecided={() => {}} />);
    expect(await screen.findByText('Która biblioteka do dat?')).toBeTruthy();
    expect(get).toHaveBeenCalledWith(`/api/agents/flows/${res.flowId}/decisions`, flowDecisionsResponseSchema);
    expect(screen.getByRole('button', { name: 'OK, zostaw' })).toBeTruthy();
    cleanup();
    get.mockClear();
    const { container } = wrap(<AgentDecisionsSlot decision={{ kind: 'plan', ref: { planId: 'x' } }} onDecided={() => {}} />);
    expect(container.textContent).toBe('');
    expect(get).not.toHaveBeenCalled();
  });

  it('run page: "Decides on its own" is a warning chip (not amber) and "Agent decisions" lists them', async () => {
    const res: RunDecisionsResponse = {
      decisionMode: 'decide_and_report',
      longFlow: null,
      decisions: [decision()],
      actionable: [],
    };
    get.mockImplementation(async () => res);
    wrap(
      <>
        <DecidesAloneChip runId={decision().runId} />
        <RunDecisions runId={decision().runId} />
      </>,
    );
    const chip = (await screen.findByText('Decyduje sam')).closest('[data-tone]');
    expect(chip?.getAttribute('data-tone')).toBe('warning');
    expect(await screen.findByRole('heading', { name: 'Decyzje agenta' })).toBeTruthy();
    expect(screen.getByText('Która biblioteka do dat?')).toBeTruthy();
    expect(screen.queryByText('Pokaż w przebiegu')).toBeNull();
  });

  it('run page: nothing for a run in ask mode without decisions', async () => {
    get.mockImplementation(async () => ({ decisionMode: 'ask', longFlow: null, decisions: [], actionable: [] }) satisfies RunDecisionsResponse);
    const { container } = wrap(
      <>
        <DecidesAloneChip runId="r" />
        <RunDecisions runId="r" />
      </>,
    );
    await waitFor(() => expect(get).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(container.textContent).toBe('');
  });
});
