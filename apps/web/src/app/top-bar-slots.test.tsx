import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen } from '@testing-library/react';

vi.mock('./session', () => ({ useSession: () => ({ user: { id: 'u1' } }) }));

import { registerTopBarSlot, TopBarSlot } from './top-bar-slots';
import { resetPanelCollapsedCache, usePanelCollapsed } from './shell/layout';

afterEach(() => {
  localStorage.clear();
  resetPanelCollapsedCache();
});

describe('TopBarSlot', () => {
  it('renders into the registered top-bar slot, and nothing without the bar (phones)', () => {
    const { unmount } = render(<TopBarSlot name="center">Karta rozmowy</TopBarSlot>);
    expect(screen.queryByText('Karta rozmowy')).toBeNull();
    unmount();

    const target = document.createElement('div');
    document.body.append(target);
    const ref = registerTopBarSlot('center');
    act(() => ref(target));
    render(<TopBarSlot name="center">Karta rozmowy</TopBarSlot>);
    expect(target.textContent).toBe('Karta rozmowy');
    act(() => ref(null));
    expect(target.textContent).toBe('');
    target.remove();
  });
});

describe('usePanelCollapsed', () => {
  it('starts expanded and toggles', () => {
    const { result } = renderHook(() => usePanelCollapsed());
    expect(result.current[0]).toBe(false);
    act(() => result.current[1]());
    expect(result.current[0]).toBe(true);
    expect(localStorage.getItem('hive.sidebar.collapsed.u1')).toBe('1');
  });
});
