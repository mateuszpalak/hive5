import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ModuleState } from '@hive/contracts';

const h = vi.hoisted(() => ({
  role: 'admin',
  modules: [] as ModuleState[],
  get: vi.fn(),
  put: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('@/lib/api', async (orig) => ({ ...(await orig<typeof import('@/lib/api')>()), api: { get: h.get, put: h.put } }));
vi.mock('@/lib/hooks', () => ({ useWsEvent: () => {} }));
vi.mock('@/ui', async (orig) => ({ ...(await orig<typeof import('@/ui')>()), toast: { error: h.toastError, success: h.toastSuccess } }));
vi.mock('./session', () => ({
  useSession: () => ({ user: { id: 'me' }, org: { id: 'org-1', role: h.role }, hasRole: (r: string) => r === 'member' || h.role === 'admin' }),
}));

import { ApiError } from '@/lib/api';
import { setLocalePreference } from '@/lib/i18n';
import { orgModules } from '@/lib/org-modules';
import { dependencyRefusal, ModulesPanel } from './ModulesPanel';

const mod = (id: string, optional: boolean, enabled = true, requires: string[] = []): ModuleState => ({ id, optional, enabled, requires });

function renderPanel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ModulesPanel />
    </QueryClientProvider>,
  );
}

describe('Settings → Features: modules (PLQ-639, D86)', () => {
  beforeEach(() => {
    setLocalePreference('en');
    h.modules = [mod('chat', false), mod('workflows', true), mod('automations', true, true, ['workflows']), mod('knowledge', true, false), mod('canvas', true)];
    h.get.mockImplementation(async () => ({ modules: h.modules }));
    h.put.mockReset();
    h.toastError.mockReset();
    h.toastSuccess.mockReset();
  });
  afterEach(() => {
    cleanup();
    orgModules.reset();
  });

  it('lists optional modules with a switch and core modules as always on', async () => {
    renderPanel();
    expect(await screen.findByRole('switch', { name: /Workflows: turn off/ })).toBeTruthy();
    expect(screen.getByRole('switch', { name: /Knowledge: turn on/ })).toBeTruthy();
    expect(screen.queryByText('Channel document')).toBeNull();
    expect(screen.queryByRole('switch', { name: /Chat/ })).toBeNull();
    expect(screen.queryByText('Chat')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Always on/ }));
    expect(screen.getByText('Chat')).toBeTruthy();
    expect(screen.getByText('Needs: Workflows')).toBeTruthy();
    expect(screen.getByText('Needed by: Automations')).toBeTruthy();
    expect(orgModules.offIn('org-1').has('knowledge')).toBe(true);
  });

  it('switches a module and takes the new state from the answer', async () => {
    h.put.mockImplementation(async () => ({ modules: h.modules.map((m) => (m.id === 'knowledge' ? { ...m, enabled: true } : m)) }));
    renderPanel();
    fireEvent.click(await screen.findByRole('switch', { name: /Knowledge: turn on/ }));
    await waitFor(() => expect(h.put).toHaveBeenCalledWith('/api/orgs/org-1/modules/knowledge', { enabled: true }, expect.anything()));
    await waitFor(() => expect(screen.getByRole('switch', { name: /Knowledge: turn off/ })).toBeTruthy());
    expect(orgModules.offIn('org-1').has('knowledge')).toBe(false);
    expect(h.toastSuccess).toHaveBeenCalled();
  });

  it('shows a dependency refusal with the names of the modules in the way', async () => {
    h.put.mockRejectedValue(new ApiError(409, 'module_dependency', 'refused', { module: 'workflows', dependents: ['automations'] }));
    renderPanel();
    fireEvent.click(await screen.findByRole('switch', { name: /Workflows: turn off/ }));
    await waitFor(() => expect(h.toastError).toHaveBeenCalledWith('Could not change the module', { description: 'Turn off first: Automations. They need Workflows.' }));
  });

  it('words both kinds of refusal and ignores other errors', () => {
    expect(dependencyRefusal(new ApiError(409, 'module_dependency', 'x', { module: 'automations', missing: ['workflows'] }))).toBe('Turn on first: Workflows. Automations needs them.');
    expect(dependencyRefusal(new ApiError(409, 'conflict', 'x'))).toBeNull();
    expect(dependencyRefusal(new Error('x'))).toBeNull();
  });
});
