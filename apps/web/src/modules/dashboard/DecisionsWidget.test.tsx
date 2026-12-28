import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DashboardActivityItem, DashboardCounters, DashboardData, DashboardDecision } from '@hive/contracts';

const post = vi.fn();
const push = vi.fn();
const slot = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { post: (...a: unknown[]) => post(...a) },
  ModuleSlot: ({ name, props }: { name: string; props: { decision: DashboardDecision; onDecided: () => void } }) => {
    slot(name, props.decision.key);
    return <button onClick={props.onDecided}>karta {props.decision.kind}</button>;
  },
}));
vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ history: { push } }),
  Link: ({ to, children, className }: { to: string; children: React.ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));

import { DecisionsWidget } from './DecisionsWidget';
import { CountersWidget } from './CountersWidget';

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
afterEach(() => {
  cleanup();
  post.mockReset();
  push.mockReset();
  slot.mockReset();
});

const now = new Date().toISOString();
const decision = (kind: DashboardDecision['kind'], title: string, ref: Record<string, string> = {}): DashboardDecision => ({
  key: `${kind}:${title}`,
  kind,
  title,
  link: `/x/${kind}`,
  createdAt: now,
  ref,
});
const failedRun: DashboardActivityItem = {
  key: 'workflow_run:r1',
  kind: 'workflow_finished',
  title: 'Feature delivery: błąd',
  detail: 'Osoba uruchamiająca agenta nie ma połączonego konta Claude. Połącz je w Ustawieniach → Konta AI.',
  link: '/workflows/runs/r1',
  at: now,
  status: 'failed',
};

describe('DecisionsWidget', () => {
  it('keeps mentions out of the hero and lists them as unanswered messages in the chat', () => {
    wrap(<DecisionsWidget decisions={[decision('mention', 'Bartek wspomina Cię'), decision('workflow_gate', 'Akceptacja wydania', { runId: 'r', nodeId: 'n' })]} activity={[]} />);
    const hero = screen.getByRole('region', { name: /Czeka na Ciebie/ });
    expect(within(hero).getByText('Akceptacja wydania')).toBeTruthy();
    expect(within(hero).queryByText('Bartek wspomina Cię')).toBeNull();
    expect(within(hero).getByText(/1 sprawa czeka/)).toBeTruthy();
    const toRead = screen.getByRole('region', { name: 'Wiadomości bez odpowiedzi' });
    expect(within(toRead).getByText('Bartek wspomina Cię')).toBeTruthy();
    fireEvent.click(within(toRead).getByText('Otwórz czat'));
    expect(push).toHaveBeenCalledWith('/chat');
  });

  it('shows a step blocked on the payer with its actions in the row, without a fold (PLQ-903)', () => {
    wrap(<DecisionsWidget decisions={[decision('workflow_blocked', 'Nie masz urządzenia, na którym ruszy krok „Plan”', { runId: 'r', nodeId: 'plan', fix: 'add_device' })]} activity={[]} />);
    const hero = screen.getByRole('region', { name: /Czeka na Ciebie/ });
    expect(within(hero).getByText('Nie masz urządzenia, na którym ruszy krok „Plan”')).toBeTruthy();
    expect(within(hero).getByText('Zablokowany krok')).toBeTruthy();
    expect(within(hero).getByText('karta workflow_blocked')).toBeTruthy();
    expect(within(hero).queryByRole('button', { expanded: false, name: 'Odpowiedz' })).toBeNull();
  });

  it('says how much more work waits for an item, and offers no quick action for a step without a device (D190)', () => {
    wrap(<DecisionsWidget decisions={[{ ...decision('workflow_blocked', 'Krok bez urządzenia', { runId: 'r', nodeId: 'plan', deviceHold: 'no_device' }), blocks: 3 }]} activity={[]} />);
    expect(screen.getByText(/czekają na to jeszcze 2 kroki/)).toBeTruthy();
    expect(slot).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Otwórz' }));
    expect(push).toHaveBeenCalledWith('/x/workflow_blocked');
  });

  it('is calm when only messages wait', () => {
    wrap(<DecisionsWidget decisions={[decision('dm', 'Masz chwilę?')]} activity={[]} />);
    expect(screen.getByText('Nic na Ciebie nie czeka.')).toBeTruthy();
    expect(screen.getByText('Masz chwilę?')).toBeTruthy();
  });

  it('shows the risk chips of an agent approval and asks to hold on high risk (idea F2)', async () => {
    post.mockResolvedValue({});
    wrap(
      <DecisionsWidget
        decisions={[
          decision('tool_approval', 'git push --force', { approvalId: 'a1', riskLevel: 'high', riskTraits: 'irreversible,external' }),
          decision('tool_approval', 'ls', { approvalId: 'a2', riskLevel: 'low', riskTraits: '' }),
        ]}
        activity={[]}
      />,
    );
    expect(screen.getByRole('list', { name: 'Wysokie ryzyko' }).textContent).toContain('nieodwracalne');
    expect(screen.getAllByRole('button', { name: 'Zatwierdź' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /Przytrzymaj, aby zatwierdzić/ }));
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Zatwierdź' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/approvals/a2', { decision: 'approve' }));
  });

  it('unfolds a waiting plan card under its row, so it is decided in place (PLQ-438)', () => {
    wrap(<DecisionsWidget decisions={[decision('plan', 'Planista: plan do akceptacji', { planId: 'p1', runId: 'r1', version: '1' })]} activity={[]} />);
    const hero = screen.getByRole('region', { name: /Czeka na Ciebie/ });
    expect(within(hero).getByText('Planista: plan do akceptacji')).toBeTruthy();
    expect(within(hero).getByText('Plan do akceptacji')).toBeTruthy();
    expect(within(hero).queryByRole('button', { name: 'Zatwierdź' })).toBeNull();
    expect(slot).not.toHaveBeenCalled();
    const toggle = within(hero).getByRole('button', { name: 'Przejrzyj plan' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(slot).toHaveBeenCalledWith('dashboard.decision', 'plan:Planista: plan do akceptacji');
    expect(within(hero).getByRole('button', { name: 'Zwiń' }).getAttribute('aria-expanded')).toBe('true');
    expect(within(hero).getByText('karta plan')).toBeTruthy();
    fireEvent.click(within(hero).getByRole('button', { name: 'Więcej działań: Planista: plan do akceptacji' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Otwórz' }));
    expect(push).toHaveBeenCalledWith('/x/plan');
  });

  it('puts a failed run under „Czeka na Ciebie” with its next step', async () => {
    post.mockResolvedValue({});
    wrap(<DecisionsWidget decisions={[]} activity={[failedRun]} />);
    expect(screen.getByRole('region', { name: /Czeka na Ciebie/ }).textContent).toContain('1 nieudany przebieg do naprawy');
    expect(screen.getByText('Feature delivery')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Połącz konto Claude' }));
    expect(push).toHaveBeenCalledWith('/settings?tab=ai-accounts');
    fireEvent.click(screen.getByRole('button', { name: 'Więcej działań: Feature delivery' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Uruchom ponownie/ }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/workflows/runs/r1/retry', {}));
  });
});

const counters = (patch: Partial<DashboardCounters>): DashboardData => ({
  decisions: [],
  activity: [],
  limits: null,
  teamLimits: null,
  unavailable: [],
  generatedAt: now,
  counters: {
    errors: { open: 0, perDay: [0, 0, 0, 0, 0, 0, 0] },
    tasks: { columns: [{ key: 'todo', label: 'Do zrobienia' }], mine: {}, team: { todo: 1 } },
    reviews: { pullRequests: 0, tasksInReview: 0 },
    workflows: { running: 0, blocked: 0, failed: 0 },
    agents: { working: 0, blocked: 0, items: [] },
    automations: { failing: 0, items: [] },
    devices: { online: 0, total: 0 },
    ...patch,
  },
});

describe('CountersWidget', () => {
  it('collapses „nothing here” tiles into one calm line', () => {
    wrap(<CountersWidget data={counters({})} />);
    expect(screen.getByText('Wszystko w porządku')).toBeTruthy();
    expect(screen.queryByText('Błędy do naprawy')).toBeNull();
    expect(screen.queryByText('Moje zadania')).toBeNull();
  });

  it('shows only tiles with something and signals a failure once', () => {
    const data = counters({ tasks: { columns: [], mine: { todo: 3 }, team: { todo: 4 } }, workflows: { running: 0, blocked: 0, failed: 1 } });
    wrap(<CountersWidget data={data} shownElsewhere={{ failedRuns: true }} />);
    expect(screen.getByText('Moje zadania')).toBeTruthy();
    expect(screen.queryByText('Workflow')).toBeNull();
    expect(screen.queryByText(/nieudany workflow/)).toBeNull();
    expect(screen.queryByText('Wszystko w porządku')).toBeNull();
    cleanup();
    wrap(<CountersWidget data={data} />);
    expect(screen.getAllByText(/nieudany workflow/)).toHaveLength(1);
  });

  it('never calls the page fine under failed runs listed in the hero', () => {
    wrap(<CountersWidget data={counters({ workflows: { running: 0, blocked: 0, failed: 2 } })} shownElsewhere={{ failedRuns: true }} />);
    expect(screen.queryByText('Wszystko w porządku')).toBeNull();
    expect(screen.getByText('Poza nieudanymi przebiegami wyżej wszystko w porządku')).toBeTruthy();
  });
});
