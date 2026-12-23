import { egressOrgResponseSchema } from '@hive/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EGRESS_DEFAULT_ALLOWLIST, EGRESS_DEFAULT_GROUPS, type AgentNetworkSetting, type EgressSettingsResponse } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const get = vi.fn();
const put = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a) },
  useSession: () => ({ user: { id: 'u1', name: 'Ala' }, org: { id: 'o1' }, projects: [] }),
}));

import { AgentNetworkPanel } from './egress';
import { AgentNetworkSummary, useAgentNetworkException, NetworkAccessField, RunNetworkNote } from './network';

let settings: EgressSettingsResponse;
const wrap = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

function Form({ initial, saved, onSubmit }: { initial: AgentNetworkSetting; saved?: AgentNetworkSetting; onSubmit?: () => void }) {
  const [v, setV] = useState(initial);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit?.();
      }}
    >
      <NetworkAccessField value={v} onChange={setV} provider="claude" saved={saved} />
      <output data-testid="value">{JSON.stringify(v)}</output>
    </form>
  );
}

beforeEach(() => {
  setLocalePreference('en');
  settings = {
    org: { enforced: true, includeDefaults: true, allow: ['registry.corp.example'], agentExtraDomains: false, agentFullAccess: false },
    updatedAt: null,
    projects: [],
    defaults: EGRESS_DEFAULT_GROUPS,
    canManage: true,
  };
  get.mockImplementation(async () => settings);
  put.mockImplementation(async (_url: string, body: unknown) => ({ org: body }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setLocalePreference('pl');
});

const radio = (name: string) => screen.getByRole('radio', { name: new RegExp(name) }) as HTMLInputElement;

describe('Network access of an agent (PLQ-562)', () => {
  it('offers narrowing, disables a widening the org does not permit and says why', async () => {
    wrap(<Form initial={{ mode: 'allowlist', extraDomains: [] }} />);
    await waitFor(() => expect(radio('Full access').disabled).toBe(true));
    expect(radio('Allowlist \\+ own domains').disabled).toBe(true);
    expect(radio('No network').disabled).toBe(false);
    expect(screen.getAllByText(/does not permit this/)).toHaveLength(2);
    fireEvent.click(radio('No network'));
    expect(screen.getByTestId('value').textContent).toBe(JSON.stringify({ mode: 'none', extraDomains: [] }));
  });

  it('adds validated extra domains without submitting the agent form', async () => {
    settings.org.agentExtraDomains = true;
    const submitted = vi.fn();
    wrap(<Form initial={{ mode: 'allowlist', extraDomains: [] }} onSubmit={submitted} />);
    await waitFor(() => expect(radio('Allowlist \\+ own domains').disabled).toBe(false));
    fireEvent.click(radio('Allowlist \\+ own domains'));
    const input = screen.getByLabelText('Domains only this agent may reach');
    fireEvent.change(input, { target: { value: '10.0.0.1' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText(/IP addresses are not allowed/)).toBeTruthy();
    fireEvent.change(input, { target: { value: 'API.Partner.example' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('value').textContent).toBe(JSON.stringify({ mode: 'allowlist_plus', extraDomains: ['api.partner.example'] }));
    expect(submitted).not.toHaveBeenCalled();
  });

  it('keeps a setting the org withdrew selectable and explains what runs get', async () => {
    wrap(<Form initial={{ mode: 'full', extraDomains: [] }} saved={{ mode: 'full', extraDomains: [] }} />);
    expect(await screen.findByText(/no longer permits this/)).toBeTruthy();
    expect(radio('Full access').disabled).toBe(false);
  });

  it('the agent page shows the effective network with a chip and one line', async () => {
    wrap(<AgentNetworkSummary agent={{ provider: 'claude', network: { mode: 'full', extraDomains: [] } }} />);
    expect(await screen.findByText('Allowlist')).toBeTruthy();
    expect(screen.getByText(new RegExp(`only the allowlist \\(${EGRESS_DEFAULT_ALLOWLIST.length + 1} entries\\).*asks for “Full access”`))).toBeTruthy();
    cleanup();
    settings.org.agentFullAccess = true;
    wrap(<AgentNetworkSummary agent={{ provider: 'claude', network: { mode: 'full', extraDomains: [] } }} />);
    expect(await screen.findByText('Full access')).toBeTruthy();
  });

  it('the agent page line follows the project chosen in the top bar, with its override', async () => {
    const agent = { provider: 'claude', network: { mode: 'allowlist' as const, extraDomains: [] } };
    const count = EGRESS_DEFAULT_ALLOWLIST.length + 1;
    wrap(<AgentNetworkSummary agent={agent} />);
    expect(await screen.findByText(new RegExp(`\\(${count} entries\\).*For runs outside a project`))).toBeTruthy();
    cleanup();
    wrap(<AgentNetworkSummary agent={agent} project={{ id: 'p1', name: 'Shop' }} />);
    expect(await screen.findByText(new RegExp(`\\(${count} entries\\).*For runs in Shop, which does not change`))).toBeTruthy();
    cleanup();
    settings.projects = [{ projectId: 'p1', projectName: 'Shop', policy: { enforce: false, add: ['api.shop.example'], remove: [] }, updatedAt: '2026-12-01T00:00:00.000Z' }];
    wrap(<AgentNetworkSummary agent={agent} project={{ id: 'p1', name: 'Shop' }} />);
    expect(await screen.findByText(new RegExp(`\\(${count + 1} entries\\).*For runs in Shop, with its changes`))).toBeTruthy();
  });

  it('the closed options label names the network only when it is not the default allowlist', async () => {
    const Label = ({ mode }: { mode: 'none' | 'allowlist' | 'full' }) => (
      <p data-testid="exception">{String(useAgentNetworkException({ agent: { provider: 'claude', network: { mode, extraDomains: [] } } }))}</p>
    );
    const label = () => screen.getByTestId('exception').textContent;
    wrap(<Label mode="none" />);
    await waitFor(() => expect(label()).toBe('Network: No network'));
    cleanup();
    wrap(<Label mode="full" />);
    await waitFor(() => expect(label()).toBe('Network: Reduced'));
    cleanup();
    wrap(
      <>
        <Label mode="allowlist" />
        <AgentNetworkSummary agent={{ provider: 'claude', network: { mode: 'allowlist', extraDomains: [] } }} />
      </>,
    );
    expect(await screen.findByText('Allowlist')).toBeTruthy();
    expect(label()).toBe('null');
  });

  it('the run page shows what the run got', () => {
    wrap(<RunNetworkNote network={{ requested: 'none', access: 'none', restricted: true, entries: 6, downgraded: null }} />);
    expect(screen.getByText('No network')).toBeTruthy();
    expect(screen.getByText(/only the AI provider \(6 domains\)/)).toBeTruthy();
  });

  it('the run page shows the forced restriction of an unattended start (D60, b1, PLQ-577)', () => {
    const { unmount } = wrap(<RunNetworkNote network={{ requested: 'full', access: 'allowlist', restricted: true, entries: 12, downgraded: null, forced: true }} />);
    expect(screen.getByText('Allowlist')).toBeTruthy();
    expect(screen.getByTestId('run-network-forced').textContent).toMatch(/automatic starts always run with the network restricted/);
    unmount();
    wrap(<RunNetworkNote network={{ requested: 'full', access: 'full', restricted: true, entries: 12, downgraded: null }} unattended />);
    expect(screen.queryByText('Full access')).toBeNull();
    expect(screen.getByText('Allowlist')).toBeTruthy();
    expect(screen.getByTestId('run-network-forced')).toBeTruthy();
  });

  it('an attended run is not marked as forced', () => {
    wrap(<RunNetworkNote network={{ requested: 'full', access: 'full', restricted: false, entries: 0, downgraded: null }} unattended />);
    expect(screen.getByText('Full access')).toBeTruthy();
    expect(screen.queryByTestId('run-network-forced')).toBeNull();
  });

  it('Settings > Agent network saves the two permissions', async () => {
    wrap(<AgentNetworkPanel />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Agents may have full network access' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Agents may have their own extra domains' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(
        '/api/agents/egress',
        { enforced: true, includeDefaults: true, allow: ['registry.corp.example'], agentExtraDomains: true, agentFullAccess: true },
        egressOrgResponseSchema,
      ),
    );
  });
});
