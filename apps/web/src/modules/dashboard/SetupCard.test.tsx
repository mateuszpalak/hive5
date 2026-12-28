import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DeviceSetup } from '@/shell';

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  createdAt: '',
  updateSettings: vi.fn(async (_patch: Record<string, unknown>) => {}),
  device: {} as unknown,
  hideDevice: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ history: { push: vi.fn() } }) }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: async () => ({ members: [{}] }) },
  coreKeys: { members: (id: string) => ['members', id] },
  agentTeamTemplate: () => null,
  openNewAgent: vi.fn(),
  useAgentList: () => ({ data: [], isLoading: false }),
  useChatChannels: () => ({ data: [], isLoading: false }),
  useProviderConnected: () => ({ connected: false, isLoading: false }),
  useDeviceSetup: () => h.device,
  useSession: () => ({ org: { id: 'o1' }, user: { id: 'u1', createdAt: h.createdAt }, projects: [], settings: h.settings, updateSettings: h.updateSettings }),
}));
vi.mock('@hive/contracts', async (original) => ({ ...(await original<object>()), orgMembersResponseSchema: {} }));

import { setLocalePreference } from '@/lib/i18n';
import { SetupCard } from './SetupCard';

const device = (patch: Partial<DeviceSetup> = {}): DeviceSetup => ({
  loading: false,
  hasDevice: false,
  needed: true,
  serverJustInstalled: false,
  actions: <button>add device</button>,
  hostSteps: null,
  hide: h.hideDevice,
  ...patch,
});
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SetupCard />
    </QueryClientProvider>,
  );

beforeEach(() => {
  setLocalePreference('en');
  h.settings = {};
  h.createdAt = new Date().toISOString();
  h.device = device();
  h.updateSettings.mockClear();
  h.hideDevice.mockClear();
});
afterEach(() => {
  cleanup();
  setLocalePreference('pl');
});

describe('one setup card on Home (PLQ-905)', () => {
  it('shows a new account one card, whose first step is the device', async () => {
    show();
    const card = await screen.findByTestId('setup-card');
    expect(screen.getAllByTestId('setup-card')).toHaveLength(1);
    expect(within(card).getByRole('heading').textContent).toBe('First steps · 0 of 6');
    expect(within(card).getByRole('button', { name: 'add device' })).toBeTruthy();
    expect(within(card).getAllByRole('listitem')).toHaveLength(6);
  });

  it('one hide puts away the first steps and the device', async () => {
    show();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Hide first steps' }))[0]!);
    expect(h.updateSettings).toHaveBeenCalledWith({ onboarding: { o1: { dismissed: true } } });
    expect(h.hideDevice).toHaveBeenCalled();
  });

  it('hiding the steps with a device keeps the device card for the day it is gone', async () => {
    h.device = device({ hasDevice: true, needed: false });
    show();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Hide first steps' }))[0]!);
    expect(h.updateSettings).toHaveBeenCalled();
    expect(h.hideDevice).not.toHaveBeenCalled();
  });

  it('an older account without a device gets the same card without the steps', async () => {
    h.createdAt = '2020-01-01T00:00:00Z';
    show();
    const card = await screen.findByTestId('setup-card');
    expect(within(card).getByRole('heading').textContent).toBe('Add a device to run agents');
    expect(within(card).queryByRole('list')).toBeNull();
    fireEvent.click(within(card).getAllByRole('button', { name: 'Hide' })[0]!);
    expect(h.hideDevice).toHaveBeenCalled();
  });

  it('keeps the host steps open after the device connected and the next step is current', async () => {
    h.device = device({ hasDevice: true, needed: false, hostSteps: <p>provider login</p> });
    show();
    const card = await screen.findByTestId('setup-card');
    expect(within(card).getByText('provider login')).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Connect a Claude account' })).toBeTruthy();
  });

  it('shows nothing when the steps are hidden and a device is there', async () => {
    h.settings = { onboarding: { o1: { dismissed: true } } };
    h.device = device({ hasDevice: true, needed: false });
    show();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('setup-card')).toBeNull();
  });
});
