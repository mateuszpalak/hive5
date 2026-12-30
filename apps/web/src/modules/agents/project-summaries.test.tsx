import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { builtinStopRuleInfos, EGRESS_DEFAULT_GROUPS, type AgentStopRule, type EgressSettingsResponse, type StopRulesListing } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const get = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => get(...a) },
  useSession: () => ({ user: { id: 'u1', name: 'Ala' }, org: { id: 'o1' }, projects: [{ id: 'p1', name: 'Shop' }] }),
  ProjectOverrideRow: ({ title, tab, state, children }: { title: string; tab: string; state: string; children?: React.ReactNode }) => (
    <section aria-label={title} data-tab={tab}>
      {state === 'ready' ? children : state}
    </section>
  ),
}));

import { ProjectNetworkSummary } from './egress';
import { ProjectStopRulesSummary } from './stop-rules';

let egress: EgressSettingsResponse;
let stop: StopRulesListing;

const rule = (id: string, projectId: string | null, label: string): AgentStopRule => ({
  id,
  orgId: 'o1',
  projectId,
  label,
  pattern: `${id} --all`,
  description: null,
  createdBy: 'u0',
  createdAt: new Date().toISOString(),
  createdByName: 'Ola',
  projectName: projectId ? 'Shop' : null,
});

const wrap = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

beforeEach(() => {
  setLocalePreference('en');
  egress = {
    org: { enforced: false, includeDefaults: true, allow: [], agentExtraDomains: false, agentFullAccess: false },
    updatedAt: null,
    projects: [{ projectId: 'p1', projectName: 'Shop', policy: { enforce: true, add: ['api.partner.example'], remove: ['pypi.org'] }, updatedAt: new Date().toISOString() }],
    defaults: EGRESS_DEFAULT_GROUPS,
    canManage: true,
  };
  stop = { builtin: builtinStopRuleInfos(), custom: [rule('c1', null, 'Docker cleanup'), rule('c2', 'p1', 'Drop the shop DB'), rule('c3', 'p9', 'Other project')], canManage: true };
  get.mockImplementation(async (url: string) => (url === '/api/agents/egress' ? egress : url === '/api/agents/stop-rules' ? stop : {}));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PLQ-602 project dialog: network override summary', () => {
  it('shows the effective state and the project override, linking to Agent network', async () => {
    wrap(<ProjectNetworkSummary projectId="p1" projectName="Shop" />);
    const row = await screen.findByRole('region', { name: 'Agent network' });
    expect(row.getAttribute('data-tab')).toBe('agents-network');
    await waitFor(() => expect(row.textContent).toContain('Restricted to the allowlist'));
    expect(row.textContent).toContain('Restricted by the project');
    expect(row.textContent).toContain('+1 added');
    expect(row.textContent).toContain('-1 removed');
    expect(row.textContent).not.toContain('No override');
  });

  it('says the organization list applies to a project without an override', async () => {
    wrap(<ProjectNetworkSummary projectId="p2" projectName="Docs" />);
    const row = await screen.findByRole('region', { name: 'Agent network' });
    await waitFor(() => expect(row.textContent).toContain('No override: the organization’s list applies.'));
    expect(row.textContent).toContain('Not restricted');
  });

  it('PLQ-945: an unsaved organization default is not shown as a restriction, unless the project restricts itself', async () => {
    egress = { ...egress, org: { ...egress.org, enforced: true } };
    wrap(<ProjectNetworkSummary projectId="p2" projectName="Docs" />);
    await screen.findByText('Default, not binding yet');
    cleanup();
    wrap(<ProjectNetworkSummary projectId="p1" projectName="Shop" />);
    await screen.findByText('Restricted to the allowlist');
    screen.getByText('Restricted by the project');
  });
});

describe('PLQ-602 project dialog: stop rules summary', () => {
  it('lists only the rules of this project', async () => {
    wrap(<ProjectStopRulesSummary projectId="p1" projectName="Shop" />);
    const row = await screen.findByRole('region', { name: 'Stop rules' });
    expect(row.getAttribute('data-tab')).toBe('agents-stop-rules');
    await waitFor(() => expect(row.textContent).toContain('Drop the shop DB'));
    expect(row.textContent).not.toContain('Docker cleanup');
    expect(row.textContent).not.toContain('Other project');
  });

  it('says which rules apply when the project has none of its own', async () => {
    wrap(<ProjectStopRulesSummary projectId="p2" projectName="Docs" />);
    const row = await screen.findByRole('region', { name: 'Stop rules' });
    await waitFor(() => expect(row.textContent).toContain('No rules of its own'));
  });
});
