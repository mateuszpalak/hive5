import { egressOrgResponseSchema, egressProjectResponseSchema } from '@hive/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EGRESS_DEFAULT_GROUPS, type EgressSettingsResponse } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const get = vi.fn();
const put = vi.fn();
const del = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a), delete: (...a: unknown[]) => del(...a) },
  useSession: () => ({
    user: { id: 'u1', name: 'Ala' },
    org: { id: 'o1' },
    projects: [
      { id: 'p1', name: 'Shop' },
      { id: 'p2', name: 'Docs' },
    ],
  }),
  useServerCapability: () => true,
}));

import { AgentNetworkPanel } from './egress';

let settings: EgressSettingsResponse;

const wrap = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

beforeEach(() => {
  setLocalePreference('en');
  settings = {
    org: { enforced: false, includeDefaults: true, allow: [], agentExtraDomains: false, agentFullAccess: false },
    updatedAt: null,
    projects: [{ projectId: 'p1', projectName: 'Shop', policy: { enforce: true, add: ['api.partner.example'], remove: [] }, updatedAt: new Date().toISOString() }],
    defaults: EGRESS_DEFAULT_GROUPS,
    canManage: true,
  };
  get.mockImplementation(async () => settings);
  put.mockImplementation(async (_url: string, body: unknown) => ({ org: body, project: body }));
  del.mockImplementation(async () => ({ ok: true }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setLocalePreference('pl');
});

describe('Settings > Agent network (PLQ-555)', () => {
  it('shows the state, the default groups and the project overrides', async () => {
    wrap(<AgentNetworkPanel />);
    expect(await screen.findByText('Not restricted')).toBeTruthy();
    expect(screen.getByText('Claude')).toBeTruthy();
    expect(screen.getByText('Package registries')).toBeTruthy();
    expect(screen.getByText('Shop')).toBeTruthy();
    expect(screen.getByText('Restricted by the project')).toBeTruthy();
    expect(screen.getByText('+1 added')).toBeTruthy();
  });

  it('validates an entry strictly and saves the org list', async () => {
    wrap(<AgentNetworkPanel />);
    await screen.findByText('Not restricted');
    const input = screen.getByLabelText('Allowed domains of the organization');
    fireEvent.change(input, { target: { value: '10.0.0.1' } });
    fireEvent.submit(input.closest('form')!);
    expect(await screen.findByText(/IP addresses are not allowed/)).toBeTruthy();
    fireEvent.change(input, { target: { value: '*.Corp.Example' } });
    fireEvent.submit(input.closest('form')!);
    expect(await screen.findByText('*.corp.example')).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'Restrict agents to the allowlist' }));
    expect(screen.getByText(/a run that cannot be restricted does not start/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(
        '/api/agents/egress',
        { enforced: true, includeDefaults: true, allow: ['*.corp.example'], agentExtraDomains: false, agentFullAccess: false },
        egressOrgResponseSchema,
      ),
    );
  });

  it('narrows a project and previews what its runs may reach', async () => {
    wrap(<AgentNetworkPanel />);
    await screen.findByText('Shop');
    expect(screen.getByRole('list', { name: 'Project overrides' }).hasAttribute('data-list-group')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('dialog', { name: 'Shop' })).toBeTruthy();
    const remove = screen.getByLabelText('Narrow: entries this project may not reach');
    fireEvent.change(remove, { target: { value: 'github.com' } });
    fireEvent.submit(remove.closest('form')!);
    fireEvent.change(remove, { target: { value: 'nothing.example' } });
    fireEvent.submit(remove.closest('form')!);
    expect(await screen.findByText('Not on the organization’s list: nothing.example')).toBeTruthy();
    expect(screen.getByText('What this project’s runs may reach')).toBeTruthy();
    expect(screen.getByText('35 entries')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Save' }).at(-1)!);
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith('/api/agents/egress/projects/p1', { enforce: true, add: ['api.partner.example'], remove: ['github.com', 'nothing.example'] }, egressProjectResponseSchema),
    );
  });

  it('removes an override', async () => {
    wrap(<AgentNetworkPanel />);
    await screen.findByText('Shop');
    fireEvent.click(screen.getByRole('button', { name: 'Remove override' }));
    await waitFor(() => expect(del).toHaveBeenCalledWith('/api/agents/egress/projects/p1'));
  });

  it('is read-only without the admin role', async () => {
    settings = { ...settings, canManage: false };
    wrap(<AgentNetworkPanel />);
    expect(await screen.findByText('Only organization admins change these settings.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });
});
