import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, renderHook, screen } from '@testing-library/react';
import { onboardingFactSource, paletteSources, provided, registerModuleContributions } from './provides';
import { HandoffButton, RunnerField, useAgentList, useRunnerDeviceList, useServerAgents } from '@/app/module-provided';

/**
 * PLQ-635 (PLQ-624): modules provide components, hooks, palette sources and onboarding facts to the
 * shell; without the providing module the '@/shell' facades render nothing and return empty data.
 */

afterEach(() => {
  cleanup();
  registerModuleContributions([]);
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
