import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WorkStreamDetail, WorkStreamRestricted, WorkStreamTaskView } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: unknown }) => children, useParams: () => ({ streamId: 's' }), useNavigate: () => vi.fn() }));
vi.mock('@/shell', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  api: { get, post },
  useSession: () => ({ org: { id: 'org' }, user: { id: 'ala' }, project: { id: 'p', name: 'App' } }),
  useProviderNames: () => ({ claude: 'Claude' }),
  useBreadcrumbTail: () => undefined,
  PageBar: ({ title, status, actions }: Record<string, unknown>) => (
    <header>
      <h1>{title as string}</h1>
      {status as never}
      {actions as never}
    </header>
  ),
}));

import { limitsDraft, newTaskKey, parseLimits, possibleDependencies, withoutTask } from './logic';
import { StreamPage } from './StreamPage';

const task = (key: string, over: Partial<WorkStreamTaskView> = {}): WorkStreamTaskView => ({
  key,
  title: `Build ${key}`,
  description: `Do ${key}`,
  acceptanceCriteria: [`${key} works`],
  dependsOn: [],
  agentId: '6f1f6ac0-0000-4000-8000-000000000001',
  repoId: '6f1f6ac0-0000-4000-8000-000000000002',
  agentName: 'Coder',
  repoName: 'App',
  state: 'waiting',
  group: 'not_started',
  reason: null,
  detail: null,
  hold: 'plan',
  waitsFor: [],
  taskId: null,
  runId: null,
  branch: null,
  attempt: 0,
  pullRequest: null,
  doneByHand: false,
  ...over,
});

const detail = (over: Partial<WorkStreamDetail> = {}): WorkStreamDetail => ({
  id: 's',
  projectId: 'p',
  title: 'Billing',
  status: 'proposed',
  paused: false,
  budgetUsedUp: false,
  payer: { id: 'ala', name: 'Ala' },
  counts: { needs_you: 0, working: 0, in_review: 0, done: 0, not_started: 2 },
  createdAt: '2026-12-28T10:00:00.000Z',
  restricted: false,
  goal: 'Ship billing',
  planner: { id: 'x', name: 'Planner', runId: 'run-0', waits: false },
  plan: { version: 2, hash: 'h'.repeat(64), approved: false, author: 'agent', note: null, createdAt: '2026-12-28T10:00:00.000Z' },
  approvedVersion: null,
  issues: [],
  limits: null,
  spend: { costUsd: 0.4, partial: false, starts: 0 },
  accounts: [{ provider: 'claude', connected: true, windowId: 'five_hour', usedPercent: 35, resetsAt: null }],
  tasks: [task('api'), task('ui', { dependsOn: ['api'], waitsFor: ['api'] })],
  canStop: true,
  canManage: true,
  ...over,
});

function show(stream: WorkStreamDetail | WorkStreamRestricted) {
  get.mockResolvedValue({ stream });
  post.mockResolvedValue({ stream });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StreamPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => setLocalePreference('en'));
afterEach(() => {
  cleanup();
  get.mockReset();
  post.mockReset();
});

describe('the approval of a plan', () => {
  it('names the payer and the limits, and approves the version on the screen', async () => {
    show(detail());
    const box = within(await screen.findByTestId('stream-approval'));
    expect(box.getByText(/You \(Ala\)/)).toBeTruthy();
    expect(box.getByText(/Your Claude account/)).toBeTruthy();
    fireEvent.change(box.getByLabelText('Budget in USD'), { target: { value: '12,5' } });
    fireEvent.change(box.getByLabelText('Starts at most'), { target: { value: '4' } });
    fireEvent.click(box.getByRole('button', { name: 'Approve and start' }));
    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0]!.slice(0, 2)).toEqual(['/api/workflows/streams/s/approve', { budgetUsd: 12.5, maxStarts: 4, maxParallel: 3, version: 2, hash: 'h'.repeat(64) }]);
  });

  it('shows what every task will do without a click', async () => {
    show(detail());
    expect(await screen.findByText('api works')).toBeTruthy();
    expect(screen.getByText('Do ui')).toBeTruthy();
  });

  it('cannot be given without valid limits', async () => {
    show(detail());
    const box = within(await screen.findByTestId('stream-approval'));
    fireEvent.change(box.getByLabelText('Budget in USD'), { target: { value: '0' } });
    expect(box.getByRole('button', { name: 'Approve and start' }).hasAttribute('disabled')).toBe(true);
  });

  it('is not offered to other people', async () => {
    const { id, projectId, title, status, paused, budgetUsedUp, counts, createdAt } = detail();
    show({ id, projectId, title, status, paused, budgetUsedUp, counts, createdAt, payer: { id: 'bob', name: 'Bob' }, restricted: true, canStop: false });
    expect(await screen.findByText('Bob pays')).toBeTruthy();
    expect(screen.queryByTestId('stream-approval')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
  });
});

describe('a running stream', () => {
  it('shows the tasks in groups with their pull requests and what they wait for', async () => {
    const pullRequest = { repo: 'acme/app', number: 7, url: 'https://github.com/acme/app/pull/7', state: 'open' as const };
    show(
      detail({
        status: 'running',
        approvedVersion: 2,
        limits: { budgetUsd: 20, maxStarts: 8, maxParallel: 3 },
        tasks: [
          task('api', { state: 'in_review', group: 'in_review', hold: null, pullRequest }),
          task('docs', { state: 'failed', group: 'needs_you', reason: 'no_pull_request', hold: null }),
          task('ui', { hold: 'dependencies', waitsFor: ['api'] }),
        ],
      }),
    );
    expect(
      within(await screen.findByTestId('stream-group-in_review'))
        .getByRole('link')
        .getAttribute('href'),
    ).toBe(pullRequest.url);
    expect(within(screen.getByTestId('stream-group-needs_you')).getByText('The agent finished without a pull request')).toBeTruthy();
    expect(within(screen.getByTestId('stream-group-not_started')).getByText('Waits for: Build api')).toBeTruthy();
    expect(screen.getByTestId('stream-spend').textContent).toContain('$0.40 of $20.00');
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(post.mock.calls[0]?.[0]).toBe('/api/workflows/streams/s/pause'));
  });

  it('asks before a retry, and offers no edit on a task that runs', async () => {
    show(
      detail({
        status: 'running',
        approvedVersion: 2,
        tasks: [task('api', { state: 'failed', group: 'needs_you', reason: 'run_failed', hold: null }), task('ui', { state: 'started', group: 'working', hold: null })],
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Build ui' }));
    expect(screen.queryByRole('button', { name: 'Edit task' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Build api' }));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(post.mock.calls[0]?.[0]).toBe('/api/workflows/streams/s/tasks/api/retry'));
  });
});

describe('editing a plan', () => {
  const plan = [
    { key: 'a', dependsOn: [] },
    { key: 'b', dependsOn: ['a'] },
    { key: 'c', dependsOn: ['b'] },
  ].map((x) => ({ ...task(x.key), ...x }));

  it('never offers a dependency that would make a circle', () => {
    expect(possibleDependencies(plan, 'b').map((x) => x.key)).toEqual(['a']);
    expect(possibleDependencies(plan, null)).toHaveLength(3);
  });

  it('drops the links to a removed task and gives a new one a free key', () => {
    expect(withoutTask(plan, 'b').map((x) => x.dependsOn)).toEqual([[], []]);
    expect(newTaskKey('Dodaj płatności!', [])).toMatch(/^[a-z0-9][a-z0-9-]*$/);
    expect(newTaskKey('API', ['api'])).toBe('api-2');
    expect(newTaskKey('✓', [])).toBe('task');
  });

  it('suggests limits that leave room for the waiting tasks, and refuses nonsense', () => {
    expect(limitsDraft(detail())).toEqual({ budgetUsd: '20', maxStarts: '3', maxParallel: '3' });
    expect(parseLimits({ budgetUsd: 'x', maxStarts: '1', maxParallel: '1' })).toBeNull();
    expect(parseLimits({ budgetUsd: '5', maxStarts: '1', maxParallel: '9' })).toBeNull();
  });
});
