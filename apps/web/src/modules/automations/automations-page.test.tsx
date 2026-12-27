import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

const search: { value: { selected?: string } } = { value: {} };
const project = { id: 'p1', name: 'Atlas app' };
const automation = (id: string, name: string, projectId: string) => ({
  id,
  name,
  description: '',
  enabled: true,
  projectId,
  trigger: { kind: 'schedule', cron: '0 9 * * *' },
  actions: [],
  ownerId: 'u1',
  createdBy: 'u1',
  catalogSlug: null,
  lastStatus: null,
  lastRunAt: null,
  nextRunAt: null,
});

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => vi.fn(),
  useSearch: () => search.value,
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useMediaQuery: () => true,
  useProjectScope: () => ({ matches: () => true }),
  useSession: () => ({ project, projects: [project, { id: 'p2', name: 'Other app' }], user: { id: 'u1' }, hasRole: () => false }),
}));
vi.mock('./api', () => ({
  useAutomations: () => ({ data: [automation('a1', 'Digest', 'p1'), automation('a2', 'Triage', 'p2')] }),
  useOptions: () => ({}),
  useRunNow: () => ({}),
  useRuns: () => ({ data: [] }),
  useSaveAutomation: () => ({}),
}));
vi.mock('@/ui', async (orig) => ({ ...(await orig<typeof import('@/ui')>()), PageHeader: () => null, NavTabs: () => null }));

const { AutomationsPage } = await import('./AutomationsPage');

afterEach(() => {
  cleanup();
  search.value = {};
});

describe('automations page', () => {
  it('opens the inspector only for a selected row, with a way to close it', () => {
    const { rerender } = render(<AutomationsPage />);
    expect(screen.queryByRole('complementary')).toBeNull();
    search.value = { selected: 'a1' };
    rerender(<AutomationsPage />);
    expect(screen.getByRole('complementary')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Zamknij' })).toBeTruthy();
  });

  it('names a project only when it is not the current one', () => {
    render(<AutomationsPage />);
    expect(screen.queryByText('Atlas app')).toBeNull();
    expect(screen.getByText('Other app')).toBeTruthy();
  });
});
