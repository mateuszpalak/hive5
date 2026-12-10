import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { onboardingFactModule, onboardingFactSource, paletteSourceModule, paletteSources, provided, providerOf, registerModuleContributions } from './provides';
import { orgModules } from './org-modules';
import { setApiOrg } from './api';
import { HandoffButton, RunnerField, useAgentList, useRunnerDeviceList, useServerAgents } from '@/app/module-provided';

/**
 * PLQ-635 (PLQ-624): modules provide components, hooks, palette sources and onboarding facts to the
 * shell; without the providing module the '@/shell' facades render nothing and return empty data.
 */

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
    expect(renderHook(() => useServerAgents()).result.current).toBe(false);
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
      { id: 'agents', provides: { useServerAgents: () => true } },
    ]);
    render(<RunnerField label="Where to run" value={null} onChange={() => {}} />);
    expect(screen.getByText('Where to run')).toBeTruthy();
    expect(renderHook(() => useRunnerDeviceList()).result.current.data).toHaveLength(1);
    expect(renderHook(() => useServerAgents()).result.current).toBe(true);
  });

  it('keeps the first provider of a key and reports the duplicate', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const first = () => true;
    registerModuleContributions([
      { id: 'agents', provides: { useServerAgents: first } },
      { id: 'other', provides: { useServerAgents: () => false } },
    ]);
    expect(provided('useServerAgents')).toBe(first);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('useServerAgents'));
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
      { id: 'agents', provides: { useAgentList: () => ({ data: [{ id: 'a1', name: 'Ala' }], isLoading: false }) } },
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
