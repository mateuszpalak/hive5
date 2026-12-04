import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLocalePreference } from '@/lib/i18n';
import type { GateRulesResponse } from './types';

const get = vi.fn();
let search: Record<string, unknown> = {};
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => get(...a) },
  useSession: () => ({
    user: { id: 'u1', name: 'Ala' },
    org: { id: 'o1' },
    projects: [
      { id: 'p1', name: 'Shop' },
      { id: 'p2', name: 'Docs' },
    ],
  }),
  useWsEvent: () => undefined,
  useWsTopic: () => undefined,
  ProjectOverrideRow: ({ title, tab, search: s, state, children }: { title: string; tab: string; search?: Record<string, string>; state: string; children?: React.ReactNode }) => (
    <section aria-label={title} data-tab={tab} data-project={s?.project}>
      {state === 'ready' ? children : state}
    </section>
  ),
}));
vi.mock('@tanstack/react-router', () => ({ useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { search } }) }));

import { GateRulesSettings, ProjectGateRulesSummary } from './GateRulesSettings';

const at = new Date().toISOString();
let response: GateRulesResponse;

const wrap = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

beforeEach(() => {
  setLocalePreference('en');
  search = {};
  response = {
    org: { orgId: 'o1', projectId: null, rules: { minApprovals: 1 }, updatedBy: null, updatedAt: at },
    projects: [{ orgId: 'o1', projectId: 'p1', rules: { minApprovals: 2, requiredUserIds: ['u2'], independentReview: true }, updatedBy: null, updatedAt: at }],
    canEdit: true,
  };
  get.mockImplementation(async (url: string) =>
    url === '/api/workflows/gate-rules' ? response : url === '/api/workflows/catalog' ? { members: [{ id: 'u2', name: 'Ola', email: 'ola@example.com' }], agents: [], tasks: [] } : {},
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PLQ-602 project dialog: gate rules summary', () => {
  it('sums up the project rules and links to Gate rules with the project preselected', async () => {
    wrap(<ProjectGateRulesSummary projectId="p1" projectName="Shop" />);
    const row = await screen.findByRole('region', { name: 'Gate rules' });
    expect(row.getAttribute('data-tab')).toBe('workflows-gate-rules');
    expect(row.getAttribute('data-project')).toBe('p1');
    await waitFor(() => expect(row.textContent).toContain('Ola'));
    expect(row.textContent).not.toContain('No extra rules');
  });

  it('says the organization rules apply when the project adds none', async () => {
    wrap(<ProjectGateRulesSummary projectId="p2" projectName="Docs" />);
    const row = await screen.findByRole('region', { name: 'Gate rules' });
    await waitFor(() => expect(row.textContent).toContain('No extra rules: the organization’s rules apply.'));
  });

  it('opens the linked project in Settings → Gate rules', async () => {
    search = { project: 'p1' };
    wrap(<GateRulesSettings />);
    const picker = await screen.findByLabelText('Pick a project');
    expect((picker as HTMLSelectElement).value).toBe('p1');
  });

  it('ignores a linked project that is not in the organization', async () => {
    search = { project: 'nope' };
    wrap(<GateRulesSettings />);
    const picker = await screen.findByLabelText('Pick a project');
    expect((picker as HTMLSelectElement).value).toBe('');
  });
});
