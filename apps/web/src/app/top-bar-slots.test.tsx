import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/lib/slots', async (original) => ({ ...(await original<object>()), ModuleSlot: () => <button type="button">Bell</button> }));
vi.mock('./session', () => ({ useSession: () => ({ user: { id: 'u1' } }) }));

import { registerTopBarSlot, TopBarSlot } from './top-bar-slots';
import { resetPanelCollapsedCache, usePanelCollapsed } from './shell/layout';
import { TopBar } from './shell/TopBar';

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

describe('TopBar layout', () => {
  it('keeps page actions left of a fixed right-most search cluster and has no New button', () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <TopBar item={null} collapsed={false} onTogglePanel={() => {}} />
      </QueryClientProvider>,
    );
    render(
      <TopBarSlot name="actions">
        <button type="button">Run</button>
      </TopBarSlot>,
    );
    const header = container.querySelector('header');
    const children = [...(header?.children ?? [])];
    const actions = container.querySelector('[data-top-bar-slot="actions"]');
    const cluster = container.querySelector('[data-top-bar-cluster="fixed"]');
    expect(children.at(-1)).toBe(cluster);
    expect(cluster?.lastElementChild?.textContent).toBe('Bell');
    expect(actions?.textContent).toBe('Run');
    expect(children.indexOf(actions as Element)).toBeLessThan(children.indexOf(cluster as Element));
    expect(cluster?.querySelector('button')?.getAttribute('aria-label')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New' })).toBeNull();
  });
});
