import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { setLocalePreference } from '@/lib/i18n';
import type { RunView } from './types';

const state = vi.hoisted(() => ({ runs: [] as unknown[], filter: null as unknown }));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, 'aria-label': label }: { children: ReactNode; 'aria-label'?: string }) => (
    <a href="/" aria-label={label}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/shell')),
  useSession: () => ({ user: { id: 'ala' }, hasRole: () => false, project: null, projects: [] }),
  useProjectScope: () => ({}),
}));
vi.mock('./api', async () => ({
  ...(await vi.importActual<object>('./api')),
  useCatalog: () => ({
    data: {
      members: [
        { id: 'ala', name: 'Ala' },
        { id: 'bartek', name: 'Bartek' },
      ],
      agents: [],
    },
  }),
  useRuns: (filter: unknown) => {
    state.filter = filter;
    return { data: state.runs, isLoading: false };
  },
}));

const { RunningNow } = await import('./WorkflowsPage');

const run = (over: Partial<RunView>): RunView =>
  ({
    id: 'aaaaaaaa-0000',
    workflowId: 'w1',
    workflowName: 'Feature delivery',
    workflowVersion: 1,
    status: 'blocked',
    context: { task: { title: 'Offline mode' } },
    steps: [],
    error: null,
    startedAt: '2026-12-29T10:00:00Z',
    finishedAt: null,
    provenance: { kind: 'user', actorId: 'ala', onBehalfOfOwner: true },
    payer: { userId: 'ala', rule: 'caller' },
    ...over,
  }) as unknown as RunView;

beforeEach(() => setLocalePreference('en'));
afterEach(() => {
  cleanup();
  state.runs = [];
  setLocalePreference('pl');
});

describe('Running now on the workflows list (D227)', () => {
  it('asks for active runs and names the workflow, the task, who started it and whose limit it uses when it is not mine (D9, PLQ-981)', () => {
    state.runs = [run({}), run({ id: 'bbbbbbbb-0000', payer: { userId: 'bartek', rule: 'handoff' } })];
    render(<RunningNow projectId="p1" />);
    expect(state.filter).toEqual({ status: 'active', projectId: 'p1' });
    expect(screen.getAllByText('Feature delivery: Offline mode')).toHaveLength(2);
    expect(screen.getByText(/Started by Ala · (?!uses)/)).toBeTruthy();
    expect(screen.getByText(/Started by Ala · uses the limit of Bartek/)).toBeTruthy();
    expect(document.querySelectorAll('[data-tone="waiting"]')).toHaveLength(2);
  });

  it('keeps the note that a run has no owner permissions, also when it failed', () => {
    state.runs = [run({ error: 'Boom', provenance: { kind: 'webhook', onBehalfOfOwner: false } as RunView['provenance'] })];
    render(<RunningNow projectId={undefined} />);
    expect(screen.getByText('Boom')).toBeTruthy();
    expect(screen.getByText('without owner permissions')).toBeTruthy();
  });

  it('draws nothing when nothing runs', () => {
    const { container } = render(<RunningNow projectId={undefined} />);
    expect(container.textContent).toBe('');
  });
});
