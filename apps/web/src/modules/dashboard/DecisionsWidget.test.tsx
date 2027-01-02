import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MotionGlobalConfig } from 'motion/react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DashboardActivityItem, DashboardCounters, DashboardData, DashboardDecision } from '@hive/contracts';

const post = vi.fn();
const push = vi.fn();
const slot = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useAgentList: () => ({ data: [{ id: 'a1', name: 'Tech Planner', slug: 'planner', avatar: null }] }),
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
import { failedRuns, listedInNeedsYou, type ShownElsewhere } from './logic';

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  MotionGlobalConfig.skipAnimations = false;
});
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
  it('lists unanswered messages after the decisions and counts only the decisions (PLQ-974)', () => {
    wrap(<DecisionsWidget decisions={[decision('mention', 'Bartek wspomina Cię'), decision('workflow_gate', 'Akceptacja wydania', { runId: 'r', nodeId: 'n' })]} activity={[]} />);
    const list = screen.getByRole('region', { name: /Czeka na Ciebie/ });
    expect(within(list).getByText(/1 sprawa czeka/)).toBeTruthy();
    expect(within(list).getAllByRole('listitem')[0]!.textContent).toContain('Akceptacja wydania');
    expect(within(list).getAllByRole('listitem')[1]!.textContent).toContain('Bartek wspomina Cię');
    fireEvent.click(within(list).getByRole('button', { name: 'Odpowiedz' }));
    expect(push).toHaveBeenCalledWith('/x/mention');
  });

  it('shows four messages and leads to the chat for the rest', () => {
    wrap(<DecisionsWidget decisions={Array.from({ length: 6 }, (_, i) => decision('dm', `Wiadomość ${i}`))} activity={[]} />);
    expect(screen.getAllByRole('button', { name: 'Odpowiedz' })).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: 'Jeszcze 2 w czacie' }));
    expect(push).toHaveBeenCalledWith('/chat');
  });

  it('shows the face of the agent that asks, but not for a person with the same name', () => {
    const { container } = wrap(<DecisionsWidget decisions={[{ ...decision('plan', 'Plan'), from: 'Tech Planner' }]} activity={[]} />);
    expect(container.querySelector('[data-agent-tile]')).toBeTruthy();
    cleanup();
    expect(wrap(<DecisionsWidget decisions={[{ ...decision('dm', 'Hej'), from: 'Tech Planner' }]} activity={[]} />).container.querySelector('[data-agent-tile]')).toBeNull();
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

  it('is calm when nothing waits', () => {
    wrap(<DecisionsWidget decisions={[]} activity={[]} />);
    expect(screen.getByText('Nic na Ciebie nie czeka.')).toBeTruthy();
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

describe('listedInNeedsYou (PLQ-946)', () => {
  const failures = (n: number) => Array.from({ length: n }, (_, i) => ({ ...failedRun, key: `workflow_run:r${i}`, title: `Flow ${i}: błąd` }));

  it('counts runs, not steps, and only the ones that wait', () => {
    const listed = listedInNeedsYou({ decisions: [decision('workflow_gate', 'a', { runId: 'r1' }), decision('workflow_blocked', 'b', { runId: 'r1' }), decision('mention', 'c')], activity: [] });
    expect(listed).toEqual({ failedRuns: false, workflowRuns: 1, waiting: true });
  });

  it('does not claim that every failed run is listed when some did not fit', () => {
    expect(listedInNeedsYou({ decisions: [], activity: failures(3) }).failedRuns).toBe(true);
    expect(failedRuns(failures(4))).toHaveLength(3);
    expect(listedInNeedsYou({ decisions: [], activity: failures(4) }).failedRuns).toBe(false);
  });
});

describe('CountersWidget', () => {
  const fold = () => screen.getByRole('button', { name: 'Liczniki i stan' });

  it('is one closed line when nothing is wrong, stuck or waiting, and unfolds on a click (PLQ-946)', () => {
    wrap(<CountersWidget data={counters({})} />);
    expect(fold().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Automatyzacje')).toBeNull();
    fireEvent.click(fold());
    expect(fold().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/nic nie utknęło/)).toBeTruthy();
  });

  it('names what is not zero on the closed line (PLQ-946)', () => {
    const data = counters({
      tasks: { columns: [], mine: { todo: 3 }, team: { todo: 4 } },
      workflows: { running: 2, blocked: 0, failed: 0 },
      reviews: { pullRequests: 1, tasksInReview: 1 },
      devices: { online: 0, total: 2 },
    });
    const { container } = wrap(<CountersWidget data={data} />);
    expect(fold().getAttribute('aria-expanded')).toBe('false');
    for (const fact of ['3 otwarte zadania', '2 przebiegi w toku', '2 do przejrzenia', 'Urządzenia online: 0 / 2']) expect(container.textContent).toContain(fact);
  });

  it.each([
    ['an open error', { errors: { open: 1, perDay: [1] } }, {}],
    ['a failing automation', { automations: { failing: 1, items: [] } }, {}],
    ['a blocked workflow', { workflows: { running: 0, blocked: 1, failed: 0 } }, {}],
    ['an agent waiting for a person', { agents: { working: 0, blocked: 1, items: [] } }, {}],
    ['a blocked run besides the one listed in Needs you', { workflows: { running: 0, blocked: 2, failed: 0 } }, { workflowRuns: 1, waiting: true }],
    ['an open error besides what Needs you lists', { errors: { open: 1, perDay: [1] } }, { waiting: true }],
  ] as [string, Partial<DashboardData['counters']>, ShownElsewhere][])('is open by itself with %s, and never says all is fine (PLQ-946)', (_name, c, elsewhere) => {
    wrap(<CountersWidget data={counters(c)} shownElsewhere={elsewhere} />);
    expect(fold().getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByText('Wszystko w porządku')).toBeNull();
  });

  it.each([
    ['a blocked step', { workflows: { running: 1, blocked: 1, failed: 0 } }, { workflowRuns: 1, waiting: true }],
    ['a handoff', { workflows: { running: 1, blocked: 0, failed: 0 } }, { waiting: true }],
  ] as [string, Partial<DashboardData['counters']>, ShownElsewhere][])('stays closed, but does not say all is fine, when only %s listed in Needs you waits (PLQ-946)', (_name, c, elsewhere) => {
    const { container } = wrap(<CountersWidget data={counters(c)} shownElsewhere={elsewhere} />);
    expect(fold().getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('Poza tym, co czeka na Ciebie, wszystko w porządku')).toBeTruthy();
    expect(screen.queryByText('Wszystko w porządku')).toBeNull();
    expect(container.textContent).toContain('1 przebieg w toku');
  });

  it('is open and links to what waits when Needs you is hidden (PLQ-946)', () => {
    wrap(<CountersWidget data={counters({})} waitingUnlisted={2} />);
    expect(fold().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('link', { name: '2 sprawy czekają na Ciebie' }).getAttribute('href')).toBe('/dashboard?tab=needs');
    expect(screen.queryByText('Wszystko w porządku')).toBeNull();
  });

  it('does not say that nothing is stuck while Needs you lists a blocked step (PLQ-946)', () => {
    wrap(<CountersWidget data={counters({ workflows: { running: 0, blocked: 1, failed: 0 } })} shownElsewhere={{ workflowRuns: 1, waiting: true }} />);
    fireEvent.click(fold());
    expect(screen.getByText('Poza tym, co czeka na Ciebie, wszystko w porządku')).toBeTruthy();
    expect(screen.queryByText(/nic nie utknęło/)).toBeNull();
  });

  it('keeps the problem on the line when somebody folds it, and opens again for a new one (PLQ-946)', () => {
    const client = new QueryClient();
    const ui = (c: Partial<DashboardData['counters']>) => (
      <QueryClientProvider client={client}>
        <CountersWidget data={counters(c)} />
      </QueryClientProvider>
    );
    const broken = { automations: { failing: 1, items: [] } };
    const { rerender } = render(ui(broken));
    fireEvent.click(fold());
    expect(fold().getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('1 automatyzacja z błędem')).toBeTruthy();
    rerender(ui({}));
    rerender(ui(broken));
    expect(fold().getAttribute('aria-expanded')).toBe('true');
  });

  it('collapses „nothing here” tiles into one calm line', () => {
    wrap(<CountersWidget data={counters({})} />);
    expect(screen.getByText('Wszystko w porządku')).toBeTruthy();
    expect(screen.queryByText('Błędy do naprawy')).toBeNull();
    expect(screen.queryByText('Moje zadania')).toBeNull();
  });

  it('shows only tiles with something and signals a failure once', () => {
    const data = counters({ tasks: { columns: [], mine: { todo: 3 }, team: { todo: 4 } }, workflows: { running: 0, blocked: 0, failed: 1 } });
    wrap(<CountersWidget data={data} shownElsewhere={{ failedRuns: true }} />);
    fireEvent.click(fold());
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
