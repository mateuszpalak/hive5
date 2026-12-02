import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Device } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

/** PLQ-554 (D53): the device sandbox in Settings → Devices: state, chips, the owner's settings. */

const h = vi.hoisted(() => ({ patch: vi.fn(), success: vi.fn(), capability: true as boolean | null }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { patch: (...a: unknown[]) => h.patch(...a) },
  useSession: () => ({ org: { id: 'org-1' }, user: { id: 'u1' } }),
  useWsEvent: vi.fn(),
  useServerCapability: () => h.capability,
}));
vi.mock('@/ui', async () => ({
  ...(await vi.importActual<object>('@/ui')),
  toast: { success: (...a: unknown[]) => h.success(...a), error: vi.fn() },
}));

import { deviceSandboxState, newPathProblem } from './sandbox';
import { DeviceSandboxSummary } from './SandboxSettings';

const base: Device = {
  id: 'd1',
  orgId: 'o1',
  ownerId: 'u1',
  name: 'MacBook',
  os: 'macOS',
  online: true,
  sharedWith: [],
  createdAt: '2026-12-01T10:00:00Z',
  lastSeenAt: null,
  revokedAt: null,
  sandbox: { enabled: true, paths: [] },
  sandboxStatus: { kind: 'seatbelt', reason: null },
};

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setLocalePreference('pl');
});

describe('device sandbox state', () => {
  it('follows the switch, the device report and the OS', () => {
    expect(deviceSandboxState(base).state).toBe('seatbelt');
    expect(deviceSandboxState({ ...base, os: 'linux', sandboxStatus: { kind: 'bwrap', reason: null } }).state).toBe('bwrap');
    expect(deviceSandboxState({ ...base, sandbox: { enabled: false, paths: [] } }).state).toBe('off');
    expect(deviceSandboxState({ ...base, os: 'linux', sandboxStatus: { kind: 'none', reason: 'bubblewrap (bwrap) is not installed' } })).toEqual({
      state: 'unavailable',
      reason: 'bubblewrap (bwrap) is not installed',
    });
    expect(deviceSandboxState({ ...base, os: 'windows', sandboxStatus: { kind: 'none', reason: 'x' } }).state).toBe('windows');
    expect(deviceSandboxState({ ...base, os: 'Windows 11', online: false, sandboxStatus: null }).state).toBe('windows');
    // online without a report: a runner before PLQ-554 (no sandbox there)
    expect(deviceSandboxState({ ...base, sandboxStatus: null }).state).toBe('old_runner');
    expect(deviceSandboxState({ ...base, online: false, sandboxStatus: null }).state).toBe('on');
    // a server before PLQ-554 does not send settings: the default (on)
    expect(deviceSandboxState({ ...base, sandbox: undefined }).state).toBe('seatbelt');
  });

  it('checks a new extra path', () => {
    expect(newPathProblem('~/datasets', 'read', [])).toBeNull();
    expect(newPathProblem('/data/models/', 'write', [])).toBeNull();
    expect(newPathProblem('', 'read', [])).toBe('empty');
    expect(newPathProblem('data', 'read', [])).toBe('absolute');
    expect(newPathProblem('C:\\Users\\me', 'read', [])).toBe('absolute');
    expect(newPathProblem('/', 'read', [])).toBe('root');
    expect(newPathProblem('~', 'read', [])).toBe('home');
    expect(newPathProblem('~/', 'read', [])).toBe('home');
    expect(newPathProblem('/data/../etc', 'read', [])).toBe('dots');
    expect(newPathProblem('/data/', 'read', [{ path: '/data', access: 'read' }])).toBe('duplicate');
    expect(newPathProblem('/data', 'write', [{ path: '/data', access: 'read' }])).toBeNull();
    expect(
      newPathProblem(
        '/x',
        'read',
        Array.from({ length: 32 }, (_, i) => ({ path: `/p${i}`, access: 'read' as const })),
      ),
    ).toBe('limit');
  });
});

describe('device sandbox in Settings → Devices', () => {
  it('shows the state chip to everyone and the settings to the owner only', () => {
    setLocalePreference('en');
    wrap(<DeviceSandboxSummary device={base} mine={false} />);
    expect(screen.getByText('Sandbox: Seatbelt')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sandbox settings' })).toBeNull();
    cleanup();
    wrap(<DeviceSandboxSummary device={{ ...base, os: 'windows', sandboxStatus: { kind: 'none', reason: null } }} mine />);
    expect(screen.getByText('No sandbox')).toBeTruthy();
    expect(screen.getByText(/recommends running agents in WSL2/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sandbox settings' })).toBeTruthy();
    cleanup();
    wrap(<DeviceSandboxSummary device={{ ...base, os: 'linux', sandboxStatus: { kind: 'none', reason: 'bubblewrap (bwrap) is not installed' } }} mine />);
    expect(screen.getByText('Sandbox unavailable').closest('[data-tone]')?.getAttribute('data-tone')).toBe('warning');
    expect(screen.getByText(/run without a sandbox: bubblewrap \(bwrap\) is not installed\. Install bubblewrap/)).toBeTruthy();
  });

  it('adds checked paths and saves the switch and the paths', async () => {
    setLocalePreference('en');
    h.patch.mockResolvedValue({ device: base });
    wrap(<DeviceSandboxSummary device={base} mine />);
    fireEvent.click(screen.getByRole('button', { name: 'Sandbox settings' }));
    const input = screen.getByLabelText('Path');
    fireEvent.change(input, { target: { value: '~' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add path' }));
    expect(screen.getByText(/The whole home directory cannot be added/)).toBeTruthy();
    fireEvent.change(input, { target: { value: '~/.ssh' } });
    expect(screen.getByText('Holds keys or tokens: the agent could read and send them.')).toBeTruthy();
    fireEvent.change(input, { target: { value: '~/datasets/' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add path' }));
    expect(screen.getByText('~/datasets')).toBeTruthy();
    fireEvent.change(screen.getByText('~/datasets').closest('li')!.querySelector('select')!, { target: { value: 'write' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Run agents in the sandbox (recommended)' }));
    expect(screen.getByText('Agents on this device will run without a sandbox.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(h.patch).toHaveBeenCalledWith('/api/runners/devices/d1', { sandbox: { enabled: false, paths: [{ path: '~/datasets', access: 'write' }] } }));
  });

  it('cannot save on a server without the capability', () => {
    setLocalePreference('en');
    h.capability = false;
    wrap(<DeviceSandboxSummary device={base} mine />);
    fireEvent.click(screen.getByRole('button', { name: 'Sandbox settings' }));
    expect(screen.getByText(/cannot store sandbox settings yet/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    h.capability = true;
  });

  it('speaks Polish', () => {
    wrap(
      <DeviceSandboxSummary
        device={{
          ...base,
          sandbox: {
            enabled: true,
            paths: [
              { path: '/a', access: 'read' },
              { path: '/b', access: 'read' },
            ],
          },
        }}
        mine={false}
      />,
    );
    expect(screen.getByText('2 dodatkowe ścieżki')).toBeTruthy();
    expect(screen.getByText(/Agenty na tym urządzeniu widzą tylko folder projektu/)).toBeTruthy();
  });
});
