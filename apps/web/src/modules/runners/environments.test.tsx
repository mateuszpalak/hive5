import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { RepoEnvironment, RunEnvironment } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const get = vi.fn();
const put = vi.fn();
const del = vi.fn();

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/app/unsaved-parts')),
  api: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a), delete: (...a: unknown[]) => del(...a) },
  platform: {},
  useSession: () => ({ org: { id: 'o' }, user: { id: 'u' } }),
  useWsEvent: () => undefined,
}));
vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: ReactNode }) => <a href="/settings">{children}</a> }));

const { readEnvironmentDraft, environmentDraft, runPollInterval } = await import('./environments');
const { ProjectEnvironments } = await import('./ProjectEnvironments');
const { EnvironmentConsents } = await import('./EnvironmentConsents');
const { RunEnvironmentCard } = await import('./RunEnvironmentCard');

const REPO = { id: 'r1', projectId: 'p1', name: 'web', slug: 'web' };
const ENVIRONMENT: RepoEnvironment = {
  repoId: 'r1',
  setup: 'npm ci',
  start: 'npm run dev',
  port: 5173,
  healthPath: '/',
  variables: ['API_KEY'],
  browser: false,
  checks: [],
  fingerprint: 'f1',
  updatedBy: { id: 'a', name: 'Ada' },
  updatedAt: '2026-12-28T08:00:00.000Z',
  allowedOnMyDevices: false,
};
const RUN: RunEnvironment = {
  runId: 'run1',
  deviceId: 'd1',
  repoId: 'r1',
  projectId: 'p1',
  state: 'ready',
  step: null,
  reason: null,
  url: 'http://127.0.0.1:41000',
  missing: [],
  exitCode: null,
  output: null,
  updatedAt: '2026-12-28T08:00:00.000Z',
};

let environments: RepoEnvironment[];
let run: RunEnvironment | null;
const show = (node: ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);

beforeEach(() => {
  setLocalePreference('en');
  environments = [ENVIRONMENT];
  run = RUN;
  get.mockImplementation((url: string) =>
    Promise.resolve(url === '/api/repos' ? { repos: [REPO, { ...REPO, id: 'r2', projectId: 'p2', name: 'other' }] } : url.includes('/runs/') ? { environment: run } : { environments }),
  );
  put.mockResolvedValue({ environment: ENVIRONMENT });
  del.mockResolvedValue({ environment: null });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setLocalePreference('pl');
});

describe('project environments (PLQ-911, D182)', () => {
  it('reads the form the way the server does', () => {
    expect(readEnvironmentDraft({ ...environmentDraft(ENVIRONMENT), variables: 'A, B  C' })).toMatchObject({ commands: { setup: 'npm ci', port: 5173, variables: ['A', 'B', 'C'] } });
    expect(readEnvironmentDraft({ setup: '', start: ' ', port: '80', healthPath: 'x', variables: 'PORT', browser: false, checks: '' })).toEqual({
      invalid: new Set(['start', 'port', 'healthPath', 'variables']),
    });
  });

  it('an admin sets the commands of a repository of this project', async () => {
    environments = [];
    show(<ProjectEnvironments projectId="p1" projectName="Shop" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Set up: web' }));
    expect(screen.queryByText('other')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Enter one line with the command')).toBeTruthy();
    expect(put).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Start command'), { target: { value: 'npm start' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Browser checks' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(
        '/api/runners/repos/r1/environment',
        { setup: null, start: 'npm start', port: 3000, healthPath: '/', variables: [], browser: true, checks: [] },
        expect.anything(),
      ),
    );
  });

  it('the device owner sees the exact commands and allows the version they see', async () => {
    show(<EnvironmentConsents />);
    expect(await screen.findByText('npm ci')).toBeTruthy();
    expect(screen.getByText('npm run dev')).toBeTruthy();
    expect(screen.getByText('hive5-core env set r1 API_KEY')).toBeTruthy();
    expect(screen.getByText('off')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Allow on my devices/ }));
    await waitFor(() => expect(put).toHaveBeenCalledWith('/api/runners/repos/r1/environment/consent', { fingerprint: 'f1' }, expect.anything()));
  });

  it('reads one command for evidence per line and shows them to the device owner', async () => {
    const checks = [
      { name: 'tests', command: 'npm test -- --reporter=dot' },
      { name: 'types', command: 'npx tsc --noEmit' },
    ];
    const draft = environmentDraft({ ...ENVIRONMENT, checks });
    expect(draft.checks).toBe('tests: npm test -- --reporter=dot\ntypes: npx tsc --noEmit');
    expect(readEnvironmentDraft({ ...draft, checks: `${draft.checks}\n\n` })).toMatchObject({ commands: { checks } });
    for (const bad of ['npm test', 'tests: a\nTests: b', '(x): a', 'tests:']) expect(readEnvironmentDraft({ ...draft, checks: bad }), bad).toEqual({ invalid: new Set(['checks']) });
    environments = [{ ...ENVIRONMENT, checks }];
    show(<EnvironmentConsents />);
    expect(await screen.findByText('For evidence: tests')).toBeTruthy();
    expect(screen.getByText('npx tsc --noEmit')).toBeTruthy();
  });

  it('the device owner sees that the environment opens a browser', async () => {
    environments = [{ ...ENVIRONMENT, browser: true }];
    show(<EnvironmentConsents />);
    expect(await screen.findByText(/open the application in an empty browser and take screenshots/)).toBeTruthy();
  });

  it('the run shows the address when ready, and the failed step with its output', async () => {
    const view = show(<RunEnvironmentCard runId="run1" active place="details" />);
    expect(await screen.findByText('http://127.0.0.1:41000')).toBeTruthy();
    view.unmount();
    run = { ...RUN, state: 'failed', step: 'setup', reason: 'exited', url: null, exitCode: 1, output: 'npm error' };
    show(<RunEnvironmentCard runId="run1" active={false} place="details" />);
    expect(await screen.findByText('Failed')).toBeTruthy();
    expect(screen.getByText('Step: setup command')).toBeTruthy();
    expect(screen.getByText('Exit code 1')).toBeTruthy();
  });

  it('the bar shows only what needs a person: a failure with its reason, a missing consent, and nothing while it starts', async () => {
    run = { ...RUN, state: 'failed', step: 'start', reason: 'exited', url: null, exitCode: 1, output: 'npm error' };
    const view = show(<RunEnvironmentCard runId="run1" active={false} place="bar" />);
    expect(await screen.findByText('Exit code 1')).toBeTruthy();
    expect(screen.getByText('The command ended.')).toBeTruthy();
    expect(screen.queryByText('npm error')).toBeNull();
    view.unmount();
    run = { ...RUN, state: 'unavailable', reason: 'needs_consent', url: null };
    const consent = show(<RunEnvironmentCard runId="run1" active place="bar" />);
    expect(await screen.findByRole('link', { name: 'See the commands' })).toBeTruthy();
    consent.unmount();
    run = { ...RUN, state: 'starting', url: null };
    const starting = show(<RunEnvironmentCard runId="run1" active place="bar" />);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
    expect(starting.container.textContent).toBe('');
  });

  it('polls only while the state can change', () => {
    expect(runPollInterval(RUN, true, 9)).toBe(3000);
    expect(runPollInterval({ ...RUN, state: 'failed' }, true, 1)).toBe(false);
    expect(runPollInterval(RUN, false, 1)).toBe(false);
    expect(runPollInterval(null, true, 1)).toBe(3000);
    expect(runPollInterval(null, true, 3)).toBe(false);
  });
});
