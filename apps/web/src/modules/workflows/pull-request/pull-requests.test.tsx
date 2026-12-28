import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { PullRequestDetails, RunPullRequest } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const get = vi.fn();
const post = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/shell')),
  api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args) },
  useWsEvent: () => {},
}));

const { PullRequests, TaskPullRequests } = await import('./PullRequests');

afterEach(() => {
  cleanup();
  get.mockReset();
  post.mockReset();
  setLocalePreference('en');
});

const SHA = 'a'.repeat(40);
const details = (over: Partial<PullRequestDetails> = {}): PullRequestDetails => ({
  title: 'Add export',
  headSha: SHA,
  headRef: 'feat/x',
  baseRef: 'main',
  checks: [
    { name: 'build', state: 'success', url: null },
    { name: 'a11y', state: 'failure', url: 'https://ci.example/1' },
  ],
  reviews: { approvedBy: ['cara'], changesRequestedBy: [], waitingFor: [] },
  methods: ['squash', 'merge'],
  githubAccount: 'hive-bot',
  changedAfterGate: false,
  ...over,
});
const pull = (over: Partial<RunPullRequest> = {}): RunPullRequest => ({
  id: 'p1',
  runId: 'r1',
  repo: 'acme/app',
  number: 7,
  url: 'https://github.com/acme/app/pull/7',
  state: 'open',
  details: details(),
  block: null,
  merged: null,
  completes: { nodeId: 'deploy', label: 'Deploy' },
  ...over,
});

const show = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const onRun = (pr: RunPullRequest) => {
  setLocalePreference('en');
  get.mockResolvedValue({ pullRequests: [pr] });
  show(<PullRequests source={{ runId: 'r1' }} heading="" />);
};
const openDialog = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Merge…' }));
  return screen.findByRole('dialog');
};

describe('a pull request on a run', () => {
  it('shows checks, reviews and the commit before anything can be clicked', async () => {
    onRun(pull());
    const card = await screen.findByTestId('pull-request');
    expect(card.textContent).toContain('1 failed · 1 passed');
    expect(card.textContent).toContain('Approved by cara');
    expect(within(card).getByTitle(SHA)).toBeTruthy();
    expect(within(card).getByRole('link', { name: 'a11y' })).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it('merges the commit shown in the dialog and says whose name GitHub shows', async () => {
    onRun(pull());
    const dialog = await openDialog();
    expect(within(dialog).getByTestId('merge-head-sha').textContent).toBe(SHA);
    expect(dialog.textContent).toContain('@hive-bot');
    expect(dialog.textContent).toContain('1 check failed');
    post.mockResolvedValue({ pullRequest: pull({ state: 'merged' }), stepCompleted: false });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0]!.slice(0, 2)).toEqual(['/api/workflows/runs/r1/pull-requests/p1/merge', { headSha: SHA, method: 'squash' }]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('completes the step only when the person ticks it', async () => {
    onRun(pull());
    const dialog = await openDialog();
    const tick = within(dialog).getByRole<HTMLInputElement>('checkbox');
    expect(tick.checked).toBe(false);
    fireEvent.click(tick);
    post.mockResolvedValue({ pullRequest: pull(), stepCompleted: true });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(post.mock.calls[0]?.[1]).toMatchObject({ completeNodeId: 'deploy' }));
  });

  it('keeps a refusal in the dialog and offers no second click on the same commit', async () => {
    onRun(pull());
    const dialog = await openDialog();
    post.mockRejectedValue(new Error('The pull request changed'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Merge' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('The pull request changed');
    expect(within(dialog).queryByRole('button', { name: 'Merge' })).toBeNull();
  });

  it('gives the reason instead of a button when a gate waits', async () => {
    onRun(pull({ block: { key: 'mergeGateWaiting', params: { gate: 'Release' } } }));
    expect((await screen.findByTestId('pull-request')).textContent).toContain('Release');
    expect(screen.queryByRole('button', { name: 'Merge…' })).toBeNull();
  });

  it('says who merged it', async () => {
    onRun(pull({ state: 'merged', details: null, merged: { at: '2026-12-28T12:00:00.000Z', byName: 'Ada', headSha: SHA, commit: 'c0ffee', githubAccount: 'hive-bot' } }));
    expect((await screen.findByTestId('pull-request')).textContent).toMatch(/Merged by Ada in Hive5.*@hive-bot/);
  });
});

describe('a pull request on a task', () => {
  it('asks for the pull requests of the task and shows nothing without one', async () => {
    get.mockResolvedValue({ pullRequests: [] });
    const { container } = show(<TaskPullRequests taskId="t1" projectId="p1" />);
    await waitFor(() => expect(get.mock.calls[0]?.[0]).toBe('/api/workflows/tasks/t1/pull-requests'));
    expect(container.textContent).toBe('');
  });
});
