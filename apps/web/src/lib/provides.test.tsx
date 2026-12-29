import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { onboardingFactModule, onboardingFactSource, paletteSourceModule, paletteSources, provided, providerOf, registerModuleContributions } from './provides';
import { orgModules } from './org-modules';
import { setApiOrg } from './api';
import {
  dashboardFetcher,
  HandoffButton,
  PublishDialog,
  RunnerField,
  startDm,
  useAgentList,
  useAgentProfile,
  useCatalogItem,
  useCatalogItems,
  useOrgAgents,
  useProviderNames,
  useRunnerDeviceList,
} from '@/app/module-provided';

afterEach(() => {
  cleanup();
  registerModuleContributions([]);
  orgModules.reset();
});

describe('module contributions', () => {
  it('without a providing module the facades render nothing and return empty data', () => {
    registerModuleContributions([]);
    render(
      <div data-testid="host">
        <RunnerField label="Where" value={null} onChange={() => {}} />
        <HandoffButton target={{ kind: 'manual', title: 'x' }} />
      </div>,
    );
    expect(screen.getByTestId('host').innerHTML).toBe('');
    expect(renderHook(() => useRunnerDeviceList()).result.current.data).toBeUndefined();
    expect(renderHook(() => useAgentList()).result.current).toEqual({ data: undefined, isLoading: false });
    expect(paletteSources('search')).toEqual([]);
    expect(onboardingFactSource('devices')).toBeUndefined();
  });

  it("uses the provider's component and hook", () => {
    registerModuleContributions([
      {
        id: 'runners',
        provides: {
          RunnerField: ({ label }) => <label>{label}</label>,
          useRunnerDevices: () => ({ data: [{ id: 'd1' } as never] }),
        },
      },
      { id: 'agents', provides: { useProviderNames: () => ({ claude: 'Claude' }) } },
    ]);
    render(<RunnerField label="Where to run" value={null} onChange={() => {}} />);
    expect(screen.getByText('Where to run')).toBeTruthy();
    expect(renderHook(() => useRunnerDeviceList()).result.current.data).toHaveLength(1);
    expect(renderHook(() => useProviderNames()).result.current).toEqual({ claude: 'Claude' });
  });

  it('keeps the first provider of a key and reports the duplicate', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const first = () => ({ claude: 'Claude' });
    registerModuleContributions([
      { id: 'agents', provides: { useProviderNames: first } },
      { id: 'other', provides: { useProviderNames: () => ({}) } },
    ]);
    expect(provided('useProviderNames')).toBe(first);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('useProviderNames'));
    warn.mockRestore();
  });

  it('splits palette sources by mode and keeps the onboarding fact readers', async () => {
    const search = { id: 'a.search', useItems: () => ({ items: [] }) };
    const people = { id: 'a.people', mode: 'new-message' as const, useItems: () => ({ items: [] }) };
    registerModuleContributions([{ id: 'a', paletteSources: [search, people], onboardingFacts: { devices: async () => 2 } }]);
    expect(paletteSources('search')).toEqual([search]);
    expect(paletteSources('new-message')).toEqual([people]);
    await expect(onboardingFactSource('devices')?.({ orgId: 'o', userId: 'u', admin: false })).resolves.toBe(2);
  });
});

describe('contributions of a module switched off in the org (PLQ-639, D86)', () => {
  it('knows the owner of each contribution and falls back while that module is off', () => {
    const source = { id: 'team.people', useItems: () => ({ items: [], searching: false }) };
    registerModuleContributions([
      {
        id: 'team',
        provides: { HandoffButton: () => <button>Hand off</button> },
        paletteSources: [source],
        onboardingFacts: { agents: async () => [] },
      },
      { id: 'agents', provides: { useAgentList: () => ({ data: [{ id: 'a1', name: 'Ala', slug: 'ala', avatar: null }], isLoading: false }) } },
    ]);
    expect(providerOf('HandoffButton')).toBe('team');
    expect(paletteSourceModule(source)).toBe('team');
    expect(onboardingFactModule('agents')).toBe('team');

    setApiOrg('o1');
    render(
      <div data-testid="host">
        <HandoffButton target={{ kind: 'manual', title: 'x' }} />
      </div>,
    );
    const agents = renderHook(() => useAgentList());
    expect(screen.getByTestId('host').textContent).toBe('Hand off');
    expect(agents.result.current.data).toHaveLength(1);

    act(() => orgModules.setOff('o1', ['team', 'agents']));
    expect(screen.getByTestId('host').innerHTML).toBe('');
    agents.rerender();
    expect(agents.result.current).toEqual({ data: undefined, isLoading: false });

    act(() => orgModules.setOff('o1', []));
    expect(screen.getByTestId('host').textContent).toBe('Hand off');
  });
});

describe('shell calls into modules go through provides (PLQ-643 plan row 3.5)', () => {
  const none = { data: undefined, isLoading: false, isError: false, error: null };

  it('without the providing modules: no button, empty data and a clear error for a DM', async () => {
    registerModuleContributions([]);
    render(
      <div data-testid="host">
        <PublishDialog onClose={() => undefined} kind="agent" slug="a" name="A" build={() => ({ kind: 'agent', slug: 'a', name: 'A', content: '' })} />
      </div>,
    );
    expect(screen.getByTestId('host').innerHTML).toBe('');
    expect(renderHook(() => useCatalogItems('agent')).result.current).toEqual(none);
    expect(renderHook(() => useCatalogItem('agent', 'a')).result.current).toEqual(none);
    expect(renderHook(() => useAgentProfile('a1')).result.current).toEqual(none);
    expect(renderHook(() => useOrgAgents()).result.current).toEqual(none);
    expect(renderHook(() => useProviderNames()).result.current).toEqual({});
    expect(dashboardFetcher()).toBeUndefined();
    await expect(startDm([{ kind: 'agent', id: 'a1' }])).rejects.toThrow();
  });

  it("uses the providing modules' hooks, components and actions", async () => {
    const items = { data: [{ slug: 'reviewer' } as never], isLoading: false, isError: false, error: null };
    const open = vi.fn(async () => ({ id: 'dm-1' }));
    const fetchDashboard = vi.fn();
    registerModuleContributions([
      { id: 'marketplace', provides: { PublishDialog: ({ name }) => <button>Publish {name}</button>, useCatalogItems: () => items } },
      { id: 'agents', provides: { useProviderNames: () => ({ claude: 'Claude' }) } },
      { id: 'chat', provides: { startDm: open } },
      { id: 'dashboard', provides: { fetchDashboard } },
    ]);
    render(<PublishDialog onClose={() => undefined} kind="agent" slug="a" name="Ala" build={() => ({ kind: 'agent', slug: 'a', name: 'Ala', content: '' })} />);
    expect(screen.getByRole('button', { name: 'Publish Ala' })).toBeTruthy();
    expect(renderHook(() => useCatalogItems('agent')).result.current).toBe(items);
    expect(renderHook(() => useProviderNames()).result.current).toEqual({ claude: 'Claude' });
    await expect(startDm([{ kind: 'user', id: 'u2' }])).resolves.toEqual({ id: 'dm-1' });
    expect(open).toHaveBeenCalledWith([{ kind: 'user', id: 'u2' }]);
    expect(dashboardFetcher()).toBe(fetchDashboard);
  });
});
