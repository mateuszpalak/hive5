import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PrFix, PrFixSwitch as PrFixSwitchView } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const get = vi.fn();
const put = vi.fn();
const post = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a), post: (...a: unknown[]) => post(...a) },
  useSession: () => ({
    user: { id: 'u1', name: 'Ala' },
    org: { id: 'o1' },
    projects: [
      { id: 'p1', name: 'Web' },
      { id: 'p2', name: 'Docs' },
    ],
  }),
  useWsEvent: () => undefined,
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, params, ...rest }: { children: React.ReactNode; params: { runId: string }; to: string }) => (
    <a {...rest} href={`/agents/runs/${params.runId}`}>
      {children}
    </a>
  ),
}));

const { RunPrFixes, TaskPrFixes } = await import('./pr-fix/PrFixCard');
const { PrFixPanel } = await import('./pr-fix/PrFixPanel');
const { PrFixSwitch } = await import('./pr-fix/PrFixSwitch');
const { guardedRunText } = await import('./trigger-events');

const at = '2026-12-28T09:00:00.000Z';
const fix = (over: Partial<PrFix> = {}): PrFix => ({
  id: 'f1',
  projectId: 'p1',
  taskId: 't1',
  repo: 'acme/web',
  number: 7,
  url: 'https://github.com/acme/web/pull/7',
  state: 'needs_person',
  reason: 'All attempts are used.',
  attemptsUsed: 1,
  maxAttempts: 3,
  attempts: [{ number: 1, runId: 'r1', state: 'pushed', startedAt: at, finishedAt: at, diffUrl: 'https://github.com/acme/web/compare/a...b' }],
  feedback: [{ id: 'x1', kind: 'checks', state: 'needs_person', label: 'unit', url: null, reason: null }],
  payer: { name: 'Ala', isViewer: true },
  canClose: true,
  updatedAt: at,
  ...over,
});

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

beforeEach(() => setLocalePreference('en'));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('automatic fixes on a run and a task (PLQ-908)', () => {
  it('shows the state, the attempts and the links to each run and its changes', async () => {
    get.mockResolvedValue({ fixes: [fix()] });
    wrap(<RunPrFixes runId="r1" />);
    expect(await screen.findByText('Attempt 1 of 3')).toBeTruthy();
    expect(screen.getByText('Needs you').closest('[data-tone]')?.getAttribute('data-tone')).toBe('waiting');
    expect(screen.getByText('Failed checks: unit')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Run of attempt 1' }).getAttribute('href')).toBe('/agents/runs/r1');
    expect(screen.getByRole('link', { name: 'Changes of attempt 1 on GitHub' }).getAttribute('href')).toContain('/compare/a...b');
    expect(get.mock.calls[0]![2]).toEqual({ query: { runId: 'r1' } });
  });

  it('tells another person whom it waits for, without amber and without a button', async () => {
    get.mockResolvedValue({ fixes: [fix({ payer: { name: 'Jan', isViewer: false }, canClose: false })] });
    wrap(<TaskPrFixes taskId="t1" projectId="p1" />);
    expect((await screen.findByText('Needs Jan')).closest('[data-tone]')?.getAttribute('data-tone')).toBe('warning');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('closes with a reason', async () => {
    get.mockResolvedValue({ fixes: [fix()] });
    post.mockResolvedValue({ fixes: [] });
    wrap(<RunPrFixes runId="r1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    fireEvent.change(screen.getByLabelText('Reason (optional)'), { target: { value: 'I do it' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);
    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0]!.slice(0, 2)).toEqual(['/api/automations/pr-fixes/f1/close', { reason: 'I do it' }]);
  });

  it('takes no space when there is nothing to show', async () => {
    get.mockResolvedValue({ fixes: [] });
    const { container } = wrap(<RunPrFixes runId="r1" />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });
});

describe('the switch in the project (PLQ-908)', () => {
  it('is off by default, turns on for me and shows who has it on', async () => {
    const off: PrFixSwitchView = { projectId: 'p1', people: [] };
    get.mockResolvedValue(off);
    put.mockResolvedValue({ projectId: 'p1', people: [{ userId: 'u1', name: 'Ala', maxAttempts: 3, enabledAt: at }] } satisfies PrFixSwitchView);
    wrap(<PrFixSwitch projectId="p1" projectName="Web" />);
    const toggle = await screen.findByRole('switch');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    await screen.findByText(/^Ala, since .*, up to 3 attempts$/);
    expect(put.mock.calls[0]![1]).toEqual({ projectId: 'p1', on: true, maxAttempts: 3 });
  });
});

it('lets every member choose the project in their own settings (PLQ-908)', async () => {
  get.mockResolvedValue({ projectId: 'p2', people: [] } satisfies PrFixSwitchView);
  wrap(<PrFixPanel />);
  fireEvent.change(screen.getByLabelText('Project'), { target: { value: 'p2' } });
  await waitFor(() => expect(get.mock.calls.at(-1)![2]).toEqual({ query: { projectId: 'p2' } }));
});

it('says why an automation was skipped, in both languages', () => {
  expect(guardedRunText({ output: { reason: 'pr_fix' } })).toContain('automatic pull request fixes');
  setLocalePreference('pl');
  expect(guardedRunText({ output: { reason: 'pr_fix' } })).toContain('automatyczne poprawki');
});
