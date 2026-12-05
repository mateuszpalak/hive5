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
  useServerCapability: () => true,
}));

import { AgentNetworkPanel } from './egress';
import { AgentNetworkSummary, NetworkAccessField, RunNetworkNote, serverNetworkGap } from './network';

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

  it('PLQ-558: says when the restriction does not hold on the server', () => {
    const def = { restricted: true, restrictedBy: 'default' } as const;
    const own = { restricted: true, restrictedBy: 'agent' } as const;
    const sdk = { server: 'sdk', sandbox: 'none' } as const;
    const core = { server: 'core', sandbox: 'none' } as const;
    expect(serverNetworkGap(def, 'server', sdk)).toBe('open');
    expect(serverNetworkGap(own, 'server', sdk)).toBe('refused');
    expect(serverNetworkGap({ restricted: true, restrictedBy: 'org' }, 'server', sdk)).toBe('refused');
    expect(serverNetworkGap(def, 'server', core)).toBe('bypass');
    expect(serverNetworkGap(def, 'server', { server: 'core' })).toBe('bypass'); // server before PLQ-556
    expect(serverNetworkGap(def, 'server', { server: 'core', sandbox: 'bwrap' })).toBeNull();
    expect(serverNetworkGap(def, 'server', { server: 'unavailable' })).toBeNull();
    expect(serverNetworkGap(def, 'my-device', sdk)).toBeNull();
    expect(serverNetworkGap(def, 'device:d1', core)).toBeNull();
    expect(serverNetworkGap(def, undefined, sdk)).toBeNull();
    expect(serverNetworkGap(def, 'server', null)).toBeNull();
    expect(serverNetworkGap({ restricted: false, restrictedBy: null }, 'server', sdk)).toBeNull();
  });

  it('PLQ-558: the agent page line on a server without a sandbox', async () => {
    let runtime: unknown = { server: 'sdk', sandbox: 'none' };
    get.mockImplementation(async (url: string) => (url === '/api/agents/runtime' ? runtime : settings));
    const agent = { provider: 'claude', network: { mode: 'allowlist' as const, extraDomains: [] } };
    // the org never saved its settings: the default restriction, which the built-in runtime skips
    wrap(<AgentNetworkSummary agent={agent} target="server" />);
    expect(await screen.findByText('Not enforced on the server')).toBeTruthy();
    expect(screen.getByText(/they get full network access/)).toBeTruthy();
    cleanup();
    // a saved (explicit) restriction: server runs do not start
    settings.updatedAt = '2026-12-01T00:00:00.000Z';
    wrap(<AgentNetworkSummary agent={agent} target="server" />);
    expect(await screen.findByText('Server runs blocked')).toBeTruthy();
    cleanup();
    // Hive5 Core without a sandbox: only the proxy variables
    runtime = { server: 'core', sandbox: 'none' };
    wrap(<AgentNetworkSummary agent={agent} target="server" />);
    expect(await screen.findByText(/which it can go around/)).toBeTruthy();
    cleanup();
    // a device run: no note and no runtime request
    get.mockClear();
    wrap(<AgentNetworkSummary agent={agent} target="my-device" />);
    expect(await screen.findByText('Allowlist')).toBeTruthy();
    expect(screen.queryByTestId('agent-network-server')).toBeNull();
    expect(get).not.toHaveBeenCalledWith('/api/agents/runtime');
    cleanup();
    // Hive5 Core with bubblewrap enforces it
    runtime = { server: 'core', sandbox: 'bwrap' };
    wrap(<AgentNetworkSummary agent={agent} target="server" />);
    expect(await screen.findByText('Allowlist')).toBeTruthy();
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/agents/runtime'));
    expect(screen.queryByTestId('agent-network-server')).toBeNull();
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
    // a record from before PLQ-577 (no `forced`, "Full access" although the proxy was on): known from the run's start mode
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
      expect(put).toHaveBeenCalledWith('/api/agents/egress', { enforced: true, includeDefaults: true, allow: ['registry.corp.example'], agentExtraDomains: true, agentFullAccess: true }),
    );
  });
});
