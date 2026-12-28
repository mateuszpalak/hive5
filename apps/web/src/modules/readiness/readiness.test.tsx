import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProjectReadinessResponse, ReadinessItem, ReadinessReport } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const get = vi.fn();
const post = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
  useSession: () => ({ org: { id: 'o' }, user: { id: 'u' } }),
  useProjectRepos: () => ({ repos: [{ id: 'r1', projectId: 'p1', name: 'web' }], isLoading: false }),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, params, ...rest }: { children: ReactNode; params: { taskId: string }; 'aria-label': string }) => (
    <a href={`/tasks/${params.taskId}`} aria-label={rest['aria-label']}>
      {children}
    </a>
  ),
}));

const { ProjectReadiness } = await import('./ProjectReadiness');

const TESTS: ReadinessItem = { check: 'tests', state: 'problem', reason: 'not_found', evidence: null, at: null };
const LINT: ReadinessItem = { check: 'lint', state: 'ok', reason: 'found', evidence: 'package.json: lint', at: null };
const CI: ReadinessItem = { check: 'ci', state: 'unknown', reason: 'github_off', evidence: null, at: null };
const report = (items: ReadinessItem[]): ReadinessReport => ({ checkedAt: '2026-12-28T08:00:00.000Z', checkedBy: { id: 'a', name: 'Ada' }, branch: 'main', commit: 'abcdef0123', items });

let data: ProjectReadinessResponse;
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ProjectReadiness projectId="p1" projectName="Shop" />
    </QueryClientProvider>,
  );

beforeEach(() => {
  setLocalePreference('en');
  data = { canCheck: true, repos: [{ repoId: 'r1', report: report([TESTS, LINT, CI]), previous: null, openTasks: [] }] };
  get.mockImplementation(() => Promise.resolve(data));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setLocalePreference('pl');
});

describe('repository readiness in project settings (PLQ-919, D187)', () => {
  it('counts the three states apart, says why a problem matters, and keeps "not checked" out of the problems', async () => {
    show();
    expect(await screen.findByText('1 of 3 in place, 1 to fix, 1 not checked')).toBeTruthy();
    expect(screen.getByText(/does not know whether its change broke something/)).toBeTruthy();
    expect(screen.getByText(/GitHub is not connected/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Fix it/ })).toHaveLength(1);
  });

  it('says a reason once for all the checks it stopped', async () => {
    data = { ...data, repos: [{ ...data.repos[0]!, report: report([{ ...CI, check: 'tests' }, { ...CI, check: 'lint' }, CI]) }] };
    show();
    expect(await screen.findByText('Tests, Linter, CI')).toBeTruthy();
    expect(screen.getAllByText(/GitHub is not connected/)).toHaveLength(1);
  });

  it('"Fix it" creates the task and then leads to it', async () => {
    post.mockImplementation(() => {
      data = { ...data, repos: [{ ...data.repos[0]!, openTasks: [{ check: 'tests', taskId: 't1' }] }] };
      return Promise.resolve({ taskId: 't1', reused: false });
    });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Fix it: Tests, web' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/readiness/repos/r1/tasks', { check: 'tests' }, expect.anything()));
    expect((await screen.findByRole('link', { name: 'Open the task: Tests, web' })).getAttribute('href')).toBe('/tasks/t1');
  });

  it('a second check shows what changed', async () => {
    show();
    const before = data.repos[0]!;
    data = { ...data, repos: [{ ...before, report: report([{ ...LINT, check: 'tests' }, LINT, CI]), previous: before.report }] };
    post.mockResolvedValue({ readiness: data.repos[0] });
    fireEvent.click(await screen.findByRole('button', { name: 'Check again: web' }));
    expect(await screen.findByText('Tests: To fix → In place')).toBeTruthy();
  });

  it('a member reads and does not check; before the first check it says so', async () => {
    data = { canCheck: false, repos: [{ repoId: 'r1', report: null, previous: null, openTasks: [] }] };
    show();
    expect(await screen.findByText(/An admin of the organization can check it/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a failed load offers to try again', async () => {
    get.mockRejectedValueOnce(new Error('down'));
    show();
    expect(await screen.findByText('Could not load the reports')).toBeTruthy();
    fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByText('1 of 3 in place, 1 to fix, 1 not checked')).toBeTruthy();
  });
});
