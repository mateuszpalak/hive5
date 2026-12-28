import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { DEPLOY_CHECK_REASONS, type DeployCheck, type DeployCheckSettingsView, type DeployFigures } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/shell')),
  api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args), put: (...args: unknown[]) => put(...args) },
  useWsEvent: () => {},
}));
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<object>()),
  Link: ({ children, params }: { children: ReactNode; params: { taskId: string } }) => <a href={`/tasks/${params.taskId}`}>{children}</a>,
}));

const { DeployChecks, DeployRegressionDetailsSlot, TaskDeployChecks } = await import('./DeployChecks');
const { ProjectDeployCheck } = await import('./DeployCheckSettings');

beforeEach(() => setLocalePreference('en'));
afterEach(() => {
  cleanup();
  for (const mock of [get, post, put]) mock.mockReset();
});

const at = '2026-12-28T10:00:00.000Z';
const figures = (over: Partial<DeployFigures> = {}): DeployFigures => ({
  before: { from: at, to: at, sessions: 12_000, errored: 48 },
  after: { from: at, to: at, sessions: 9_000, errored: 279 },
  newIssues: { count: 7, more: false, top: [{ id: '7', shortId: 'WEB-7', title: 'TypeError: x is undefined', events: 214, url: 'https://sentry.io/issues/7/' }] },
  otherReleases: [],
  ...over,
});
const check = (over: Partial<DeployCheck> = {}): DeployCheck => ({
  id: 'c1',
  runId: 'r1',
  repo: 'acme/app',
  number: 7,
  url: 'https://github.com/acme/app/pull/7',
  state: 'regression',
  reason: 'errors_rose',
  environment: 'production',
  sentryProject: 'web',
  release: { version: 'web@1.2.3', url: 'https://sentry.io/releases/web/', commits: 3, deployedAt: at },
  until: at,
  figures: figures(),
  handled: null,
  ...over,
});
const show = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const card = async (over: Partial<DeployCheck> = {}) => {
  get.mockResolvedValue({ checks: [check(over)] });
  show(<DeployChecks source={{ runId: 'r1' }} heading="" />);
  return screen.findByTestId('deploy-check');
};

describe('the check after a deploy', () => {
  it('shows a regression with the rates, the numbers and links to Sentry', async () => {
    const text = (await card()).textContent;
    for (const part of ['Regression', '0.4% of sessions with an error', '48 of 12,000 sessions', '3.1% of sessions with an error', '214 events', 'and 6 more', 'The release has 3 commits'])
      expect(text).toContain(part);
    expect(screen.getByRole('link', { name: 'TypeError: x is undefined' }).getAttribute('href')).toBe('https://sentry.io/issues/7/');
    expect(screen.getByRole('link', { name: 'web@1.2.3' })).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it('creates a task only on a click', async () => {
    await card();
    post.mockResolvedValue({ taskId: 't9', reused: false });
    fireEvent.click(screen.getByRole('button', { name: 'Create a fix task' }));
    await waitFor(() => expect(post.mock.calls.map((c) => c[0])).toEqual(['/api/workflows/deploy-checks/c1/fix-task']));
  });

  it('only shows the numbers beside the list of "Needs you" (D190)', async () => {
    get.mockResolvedValue({ checks: [check()] });
    show(<DeployRegressionDetailsSlot decision={{ kind: 'deploy_regression', ref: { runId: 'r1', checkId: 'c1' } }} />);
    expect((await screen.findByTestId('deploy-check')).textContent).toContain('Regression');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('links to the task and offers nothing more once handled', async () => {
    const el = await card({ handled: { at, byName: 'Ada', taskId: 't9' } });
    expect(el.textContent).toContain('Fix task created by Ada');
    expect(screen.getByRole('link', { name: 'Open the fix task' }).getAttribute('href')).toBe('/tasks/t9');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('gives a reason for every "not checked" and "not certain", in both languages', async () => {
    for (const locale of ['en', 'pl'] as const) {
      setLocalePreference(locale);
      for (const reason of DEPLOY_CHECK_REASONS) {
        const el = await card({ state: 'uncertain', reason, figures: figures({ otherReleases: ['web@2'] }) });
        expect(el.textContent).not.toMatch(/reason\.|\{\w+\}/);
        cleanup();
      }
    }
  });

  it('offers no action without a regression', async () => {
    const el = await card({ id: null, state: 'unchecked', reason: 'off', release: null, figures: null, until: null });
    expect(el.textContent).toContain('Not checked');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows nothing on a task without a merged pull request', async () => {
    get.mockResolvedValue({ checks: [] });
    const { container } = show(<TaskDeployChecks taskId="t1" projectId="p1" />);
    await waitFor(() => expect(get.mock.calls[0]?.[0]).toBe('/api/workflows/tasks/t1/deploy-checks'));
    expect(container.textContent).toBe('');
  });
});

describe('the switch in the project settings', () => {
  const view = (over: Partial<DeployCheckSettingsView> = {}): DeployCheckSettingsView => ({
    settings: { on: false, environment: 'production', hours: 4 },
    sentryConnected: true,
    sentryProjects: ['web'],
    canChange: true,
    ...over,
  });

  it('is off at first and saves what an admin turns on', async () => {
    get.mockResolvedValue(view());
    put.mockResolvedValue(view({ settings: { on: true, environment: 'production', hours: 4 } }));
    show(<ProjectDeployCheck projectId="p1" projectName="App" />);
    const toggle = await screen.findByRole('switch');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    await waitFor(() => expect(put.mock.calls[0]?.slice(0, 2)).toEqual(['/api/workflows/deploy-checks/projects/p1', { on: true, environment: 'production', hours: 4 }]));
    expect(await screen.findByDisplayValue('production')).toBeTruthy();
  });

  it('says when Sentry is not connected, and is read-only for members', async () => {
    get.mockResolvedValue(view({ sentryConnected: false, canChange: false }));
    show(<ProjectDeployCheck projectId="p1" projectName="App" />);
    expect(await screen.findByText(/Sentry is not connected/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('switch').disabled).toBe(true);
  });
});
