import { runPlanResponseSchema } from '@hive/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { RunPlan } from '@hive/contracts';

const post = vi.fn();
const get = vi.fn();
let session = { user: { id: 'u1' }, org: { id: 'o1' }, admin: false };
let capability: boolean | null = true;
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a), put: vi.fn() },
  useSession: () => ({ user: session.user, org: session.org, hasRole: (r: string) => r === 'admin' && session.admin }),
  useServerCapability: () => capability,
  useWsEvent: () => {},
}));

import { PlanCard, PlanDecisionSlot, PlanFirstSwitch, planNoticeRef, planOutcome, plansOfRun, providerPlanSupport } from './plan-first';

const plan: RunPlan = {
  id: '11111111-1111-4111-8111-111111111111',
  runId: 'r1',
  orgId: 'o1',
  agentId: 'ag1',
  agentName: 'Planista',
  actingUserId: 'u1',
  version: 2,
  markdown: '# Plan\n\n1. Przeczytać `pay.ts`\n2. Dopisać testy',
  source: 'exit_plan_mode',
  status: 'pending',
  feedback: null,
  decidedBy: null,
  decidedAt: null,
  createdAt: new Date().toISOString(),
  title: 'Napraw walidację',
  chat: null,
};

const wrap = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

beforeEach(() => {
  session = { user: { id: 'u1' }, org: { id: 'o1' }, admin: false };
  capability = true;
  post.mockImplementation(async () => ({ plan }));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PlanCard', () => {
  it('shows the plan as markdown, waiting on me (amber chip), and approves the version shown', async () => {
    wrap(<PlanCard plan={plan} />);
    expect(screen.getByRole('heading', { name: 'Plan' })).toBeTruthy();
    expect(screen.getByText('pay.ts')).toBeTruthy();
    expect(screen.getByText('Czeka na Ciebie').closest('[data-tone]')?.getAttribute('data-tone')).toBe('waiting');
    expect(screen.getByText('Plan do akceptacji: wersja 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Zatwierdź plan' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith(`/api/agents/plans/${plan.id}/decide`, { action: 'approve', version: 2 }, runPlanResponseSchema));
  });

  it('„Popraw plan” needs feedback and sends it with the version', async () => {
    wrap(<PlanCard plan={plan} />);
    fireEvent.click(screen.getByRole('button', { name: 'Popraw plan…' }));
    const send = screen.getByRole('button', { name: 'Wyślij uwagi' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Co poprawić w planie'), { target: { value: '  Najpierw testy  ' } });
    fireEvent.click(send);
    await waitFor(() => expect(post).toHaveBeenCalledWith(`/api/agents/plans/${plan.id}/decide`, { action: 'revise', feedback: 'Najpierw testy', version: 2 }, runPlanResponseSchema));
  });

  it('„Odrzuć” takes an optional reason', async () => {
    wrap(<PlanCard plan={plan} />);
    fireEvent.click(screen.getByRole('button', { name: 'Odrzuć…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Odrzuć plan' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith(`/api/agents/plans/${plan.id}/decide`, { action: 'reject', version: 2 }, runPlanResponseSchema));
  });

  it('someone else sees the plan but no buttons; an admin decides', () => {
    session = { user: { id: 'u2' }, org: { id: 'o1' }, admin: false };
    const { unmount } = wrap(<PlanCard plan={plan} />);
    expect(screen.queryByRole('button', { name: 'Zatwierdź plan' })).toBeNull();
    expect(screen.getByText('Czeka na decyzję')).toBeTruthy();
    unmount();
    session = { user: { id: 'u2' }, org: { id: 'o1' }, admin: true };
    wrap(<PlanCard plan={plan} />);
    expect(screen.getByRole('button', { name: 'Zatwierdź plan' })).toBeTruthy();
  });

  it('a decided version is one line: who decided and which version (the plan stays readable)', () => {
    wrap(<PlanCard plan={{ ...plan, status: 'approved', decidedBy: { id: 'u1', name: 'Ala' }, decidedAt: new Date().toISOString() }} />);
    expect(screen.getByText('Plan v2 zatwierdzony · Ty')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Zatwierdź plan' })).toBeNull();
    expect(screen.getByText('pay.ts')).toBeTruthy();
  });
});

describe('plan helpers', () => {
  it('describes every outcome', () => {
    expect(planOutcome({ ...plan, status: 'revision_requested', decidedBy: { id: 'u2', name: 'Bartek' }, feedback: 'Dodaj testy' }, 'u1')).toBe('Plan v2: poprawki · Bartek: „Dodaj testy”');
    expect(planOutcome({ ...plan, status: 'rejected', decidedBy: null, feedback: null })).toBe('Plan v2 odrzucony');
    expect(planOutcome({ ...plan, status: 'cancelled' })).toBe('Plan v2 bez decyzji (przebieg się zakończył)');
  });

  it('reads the plan id from a notice link (chat or run page)', () => {
    expect(planNoticeRef({ kind: 'decision', link: `/chat/c1?plan=${plan.id}` })).toBe(plan.id);
    expect(planNoticeRef({ kind: 'approval', link: `/agents/runs/r1?plan=${plan.id}` })).toBe(plan.id);
    expect(planNoticeRef({ kind: 'approval', link: '/agents/runs/r1' })).toBeNull();
    expect(planNoticeRef({ kind: 'mention', link: `/chat/c1?plan=${plan.id}` })).toBeNull();
  });

  it('orders the versions of a run', () => {
    const v1 = { ...plan, id: 'a', version: 1 };
    expect(plansOfRun([plan, v1, { ...plan, id: 'x', runId: 'r9' }], 'r1').map((p) => p.version)).toEqual([1, 2]);
  });
});

describe('PlanFirstSwitch', () => {
  it('is disabled with the reason for a provider without a plan mode (Codex)', () => {
    const support = providerPlanSupport([{ id: 'codex', name: 'Codex', available: true }], 'codex');
    expect(support.status).toBe('unsupported');
    const onChange = vi.fn();
    wrap(<PlanFirstSwitch checked onChange={onChange} support={support} />);
    const sw = screen.getByRole('switch', { name: 'Najpierw plan' }) as HTMLButtonElement;
    expect(sw.disabled).toBe(true);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/Codex has no planning mode/)).toBeTruthy();
  });

  it('works for a provider that plans first, and explains an older server', () => {
    const onChange = vi.fn();
    const { unmount } = wrap(<PlanFirstSwitch checked={false} onChange={onChange} support={providerPlanSupport([{ id: 'claude', name: 'Claude', available: true, planMode: true }], 'claude')} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Najpierw plan' }));
    expect(onChange).toHaveBeenCalledWith(true);
    unmount();
    capability = false;
    wrap(<PlanFirstSwitch checked={false} onChange={onChange} support={{ status: 'supported' }} />);
    expect(screen.getByText(/nie obsługuje jeszcze trybu „Najpierw plan”/)).toBeTruthy();
  });
});

describe('PlanDecisionSlot (Dashboard / Inbox, PLQ-438)', () => {
  it('shows the waiting plan card of a `plan` decision and decides it in place', async () => {
    get.mockImplementation(async () => ({ plan }));
    const onDecided = vi.fn();
    wrap(<PlanDecisionSlot decision={{ kind: 'plan', ref: { planId: plan.id, runId: 'r1', version: '2' } }} onDecided={onDecided} />);
    expect(await screen.findByText('Plan do akceptacji: wersja 2')).toBeTruthy();
    expect(get).toHaveBeenCalledWith(`/api/agents/plans/${plan.id}`, runPlanResponseSchema);
    fireEvent.click(screen.getByRole('button', { name: 'Popraw plan…' }));
    fireEvent.change(screen.getByLabelText('Co poprawić w planie'), { target: { value: 'Najpierw testy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Wyślij uwagi' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith(`/api/agents/plans/${plan.id}/decide`, { action: 'revise', feedback: 'Najpierw testy', version: 2 }, runPlanResponseSchema));
    await waitFor(() => expect(onDecided).toHaveBeenCalled());
  });

  it('ignores other decision kinds', () => {
    const { container } = wrap(<PlanDecisionSlot decision={{ kind: 'choice', ref: { planId: plan.id } }} onDecided={() => {}} />);
    expect(container.innerHTML).toBe('');
    expect(get).not.toHaveBeenCalled();
  });
});
