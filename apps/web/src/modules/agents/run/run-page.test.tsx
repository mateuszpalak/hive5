import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { AgentRunDetails, ResultReview, RunStatus } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const session = { user: { id: 'u1', name: 'Ala', avatarUrl: null }, org: { id: 'o1' }, hasRole: () => false };
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/app/review-findings/ReviewFindingsPanel')),
  ...(await vi.importActual<object>('@/app/review-findings/messages')),
  api: { get: () => new Promise(() => undefined) },
  useSession: () => session,
  useWsEvent: () => undefined,
  ModuleSlot: ({ name, props }: { name: string; props: { place?: string } }) => <i data-testid={`${name}:${props.place ?? ''}`} />,
  HandoffButton: ({ variant }: { variant: string }) => <button data-variant={variant}>Hand off</button>,
  DeviceWaitNotice: ({ children, actions }: { children: ReactNode; actions: ReactNode }) => (
    <div>
      {children}
      {actions}
    </div>
  ),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, params }: { children: ReactNode; params: { runId: string } }) => <a href={`/agents/runs/${params.runId}`}>{children}</a>,
  useNavigate: () => vi.fn(),
  useLocation: () => '',
}));

const { NextStep } = await import('./NextStep');
const { placeOfAddress } = await import('./use-run-view');
const { runTitle } = await import('../format');

const PROMPT = 'You were assigned the task SHOP-7: Fix the login\nProject: Shop';
const run = (over: Partial<AgentRunDetails> = {}) =>
  ({ id: 'r1', agentId: 'a1', actingUserId: 'u1', executorUserId: null, runner: 'server', prompt: PROMPT, context: { taskId: 't1' }, error: null, planPhase: null, ...over }) as AgentRunDetails;
const review = (over: Partial<ResultReview> = {}) =>
  ({
    id: 'rv1',
    status: 'pending',
    latestVersion: 1,
    acceptedVersion: null,
    revisionRunId: null,
    merge: null,
    canDecide: true,
    canAccept: true,
    versions: [{ version: 1, runId: 'r1', files: [{ path: 'a.ts' }], additions: 2, deletions: 2 }],
    ...over,
  }) as ResultReview;
const approval = { id: 'ap1', kind: 'tool', title: 'npm install' } as never;

const onOpenChanges = vi.fn();
const onShowWork = vi.fn();
function bar(status: RunStatus, over: Partial<Parameters<typeof NextStep>[0]> = {}) {
  const active = ['running', 'blocked', 'queued'].includes(status);
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <NextStep run={run()} status={status} active={active} approvals={[]} review={null} view="work" onOpenChanges={onOpenChanges} onShowWork={onShowWork} {...over} />
    </QueryClientProvider>,
  );
}
const steps = () => document.querySelectorAll('[data-run-step]').length;

beforeEach(() => setLocalePreference('en'));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState(null, '', '/');
  setLocalePreference('pl');
});

describe('the next step of a run (PLQ-940, D200)', () => {
  it('is empty while the agent works and after an ordinary end', () => {
    bar('running');
    expect(steps()).toBe(0);
    cleanup();
    bar('succeeded');
    expect(steps()).toBe(0);
    expect(screen.getByTestId('agents.run.environment:bar')).toBeTruthy();
  });

  it('leads to the changes that wait for a review, but not from the changes themselves', () => {
    bar('succeeded', { review: review() });
    expect(document.querySelector('[data-run-step]')!.textContent).toContain('1 file, +2 −2');
    fireEvent.click(screen.getByRole('button', { name: 'Review the changes' }));
    expect(onOpenChanges).toHaveBeenCalled();
    cleanup();
    bar('succeeded', { review: review(), view: 'changes' });
    expect(steps()).toBe(0);
  });

  it('offers the commit after acceptance only to the person who may create it, and nothing once merged', () => {
    const accepted = { status: 'accepted', acceptedVersion: 1 } as const;
    bar('succeeded', { review: review(accepted) });
    expect(screen.getByRole('button', { name: 'Open the changes' })).toBeTruthy();
    cleanup();
    bar('succeeded', { review: review({ ...accepted, canAccept: false }) });
    expect(steps()).toBe(0);
    cleanup();
    bar('succeeded', { review: review({ status: 'merged', canDecide: false, canAccept: false }) });
    expect(steps()).toBe(0);
  });

  it('shows a request for approval in both tabs and tells another person who decides', () => {
    bar('blocked', { approvals: [approval], view: 'changes' });
    expect(screen.getByText('The agent asks for approval')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(onShowWork).toHaveBeenCalledWith('approval-ap1');
    cleanup();
    bar('blocked', { approvals: [approval], run: run({ actingUserId: 'u2' }) });
    expect(screen.getByText('waiting for the person who started the run')).toBeTruthy();
  });

  it('shows the error with a way to hand off, and a long one leads to its full text', () => {
    bar('failed', { run: run({ error: 'The limit is used up' }) });
    expect(screen.getByText('The limit is used up')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hand off' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show' })).toBeNull();
    cleanup();
    bar('failed', { run: run({ error: 'x'.repeat(500), actingUserId: 'u2' }) });
    expect(screen.queryByRole('button', { name: 'Hand off' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(onShowWork).toHaveBeenCalledWith('run-error');
  });

  it('a cancelled run asks for nothing unless a link asked to hand it off', () => {
    bar('cancelled');
    expect(steps()).toBe(0);
    cleanup();
    window.history.replaceState(null, '', '/agents/runs/r1?handoff=1');
    bar('cancelled');
    expect(screen.getByRole('button', { name: 'Hand off' }).getAttribute('data-variant')).toBe('primary');
  });
});

describe('addresses of the run page', () => {
  it.each([
    ['', '', null],
    ['?view=activity', '', { view: 'work' }],
    ['?view=raw', '', { view: 'work', rawLog: true }],
    ['?view=review', '', { view: 'changes' }],
    ['?view=changes', '', { view: 'changes' }],
    ['?view=work', '#przeglad', { view: 'changes' }],
    ['?view=changes', 'continue', { view: 'work' }],
    ['?view=changes', '#file-a', { view: 'changes' }],
    ['?view=other', '', null],
  ])('%s%s', (search, hash, place) => expect(placeOfAddress(search, hash)).toEqual(place));
});

describe('the title of a run', () => {
  it('is the title of its task, also when the run was stored without one, and never for a private run', () => {
    expect(runTitle(run())).toBe('Fix the login');
    expect(runTitle(run({ privateView: 'status', prompt: '', context: {} }))).not.toContain('Fix');
    expect(runTitle(run({ context: {}, prompt: 'Write the docs' }))).toBe('Write the docs');
  });
});
