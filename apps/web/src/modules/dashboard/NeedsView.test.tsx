import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { dashboardDataSchema, type DashboardData, type DashboardDecision } from '@hive/contracts';

const nav = vi.hoisted(() => ({ search: {} as Record<string, unknown>, wide: true, push: vi.fn(), replace: vi.fn(), post: vi.fn() }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/shortcuts')),
  ...(await vi.importActual<object>('@/lib/needs-return')),
  api: { post: nav.post },
  ModuleSlot: ({ name, props }: { name: string; props: { decision: DashboardDecision } }) => (
    <p>
      {name} {props.decision.key}
    </p>
  ),
  useMediaQuery: () => nav.wide,
  useAgentList: () => ({ data: [] }),
}));
vi.mock('@tanstack/react-router', () => {
  const router = { history: { push: nav.push, replace: nav.replace } };
  return { useRouter: () => router, useRouterState: ({ select }: { select: (s: object) => unknown }) => select({ location: { search: nav.search } }) };
});

import { NeedsView } from './NeedsView';

const decision = (key: string, kind: DashboardDecision['kind'], minute: number, extra: Partial<DashboardDecision> = {}): DashboardDecision => ({
  key,
  kind,
  title: `Title ${key}`,
  link: `/x/${key}`,
  createdAt: `2026-12-28T10:0${minute}:00Z`,
  ref: { runId: `run-${key}`, nodeId: 'n' },
  ...extra,
});

const ITEMS = [
  decision('approval', 'tool_approval', 1, { ref: { approvalId: 'a1', runId: 'ar1', riskLevel: 'low', riskTraits: '' } }),
  decision('gate', 'workflow_gate', 5, { blocks: 4 }),
  decision('review', 'workflow_review', 2, { detail: 'Check the deployment' }),
  decision('mention', 'mention', 0),
];

const dataWith = (decisions: DashboardDecision[]): DashboardData =>
  dashboardDataSchema.parse({ decisions, activity: [], counters: {}, agents: [], limits: [], teamLimits: [], unavailable: [], generatedAt: '2026-12-28T10:00:00Z' });

const ui = (decisions: DashboardDecision[]) => (
  <QueryClientProvider client={new QueryClient()}>
    <NeedsView data={dataWith(decisions)} error={null} onRetry={() => {}} />
  </QueryClientProvider>
);

const rows = () => [...document.querySelectorAll<HTMLElement>('[data-needs-row]')].map((r) => r.dataset['needsRow']);
const detail = () => within(screen.getByTestId('needs-detail'));

beforeEach(() => {
  nav.search = {};
  nav.wide = true;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Needs you: list and details (PLQ-915, D190)', () => {
  it('groups by what to do, the most blocking first, and keeps messages out of the groups', () => {
    render(ui(ITEMS));
    expect(rows()).toEqual(['gate', 'approval', 'review']);
    expect(within(screen.getByRole('region', { name: 'Zdecyduj' })).getByText('Title gate')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Sprawdź' })).getByText('Title review')).toBeTruthy();
    expect(screen.getByText(/3 sprawy czekają na Ciebie/)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Wiadomości bez odpowiedzi' })).getByText('Title mention')).toBeTruthy();
  });

  it('shows the first item beside the list, with no way to decide a gate (D7)', () => {
    render(ui(ITEMS));
    expect(detail().getByRole('heading', { name: 'Title gate' })).toBeTruthy();
    expect(detail().getByText('dashboard.decision.details gate')).toBeTruthy();
    const gateRow = document.querySelector('[data-needs-row="gate"]')!.closest('li')!;
    for (const scope of [detail(), within(gateRow)]) expect(scope.queryByRole('button', { name: /Zatwierdź|Odrzuć/ })).toBeNull();
  });

  it('keeps the quick answer of a tool approval in the list, not in the details', () => {
    nav.search = { item: 'approval' };
    render(ui(ITEMS));
    expect(screen.getAllByRole('button', { name: 'Zatwierdź' })).toHaveLength(1);
    expect(detail().queryByRole('button', { name: 'Zatwierdź' })).toBeNull();
  });

  it('opens a gate on its run page and remembers where to come back', () => {
    render(ui(ITEMS));
    fireEvent.click(detail().getByRole('button', { name: 'Otwórz i zdecyduj' }));
    expect(nav.push).toHaveBeenCalledWith('/workflows/runs/run-gate?gate=n', { needsReturn: { key: 'gate', queue: ['approval', 'review'] } });
  });

  it('moves with the keyboard, not while a dialog is open', () => {
    render(ui(ITEMS));
    fireEvent.keyDown(document.body, { key: 'j' });
    expect(nav.replace).toHaveBeenLastCalledWith('/dashboard?tab=needs&item=approval');
    nav.replace.mockClear();
    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    document.body.append(dialog);
    fireEvent.keyDown(document.body, { key: 'j' });
    fireEvent.keyDown(document.body, { key: 'Enter' });
    dialog.remove();
    expect(nav.replace).not.toHaveBeenCalled();
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('goes to the next item when the selected one is gone', () => {
    nav.search = { item: 'approval' };
    const view = render(ui(ITEMS));
    act(() => view.rerender(ui(ITEMS.filter((d) => d.key !== 'approval'))));
    expect(detail().getByRole('heading', { name: 'Title review' })).toBeTruthy();
    expect(nav.replace).toHaveBeenCalledWith('/dashboard?tab=needs&item=review');
  });

  it('on a phone shows the list, then the details as a separate screen with a way back', () => {
    nav.wide = false;
    const view = render(ui(ITEMS));
    expect(screen.queryByTestId('needs-detail')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Title review' }));
    expect(nav.push).toHaveBeenCalledWith('/dashboard?tab=needs&item=review');
    nav.search = { item: 'review' };
    act(() => view.rerender(ui([...ITEMS])));
    expect(detail().getByText('dashboard.decision.details review')).toBeTruthy();
    expect(screen.getByLabelText('Czekające sprawy').className).toContain('hidden');
    fireEvent.click(detail().getByRole('button', { name: 'Wróć do listy' }));
    expect(nav.replace).toHaveBeenCalledWith('/dashboard?tab=needs');
  });
});
