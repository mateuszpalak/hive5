import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const SLOT_BUTTONS: Record<string, string> = vi.hoisted(() => ({ 'shell.topbar.before-search': 'Preview', 'shell.topbar.end': 'Bell' }));
vi.mock('@/lib/slots', async (original) => ({ ...(await original<object>()), ModuleSlot: ({ name }: { name: string }) => <button type="button">{SLOT_BUTTONS[name]}</button> }));
vi.mock('./session', () => ({ useSession: () => ({ user: { id: 'u1' } }) }));

import { registerTopBarSlot, TopBarSlot } from './top-bar-slots';
import { resetPanelCollapsedCache, usePanelCollapsed } from './shell/layout';
import { PhoneTopBar, TopBar } from './shell/TopBar';
import { shellMessages } from './messages';
import runners from '@/modules/runners/module';

const buttonNames = (root: Element | null) => [...(root?.querySelectorAll('button') ?? [])].map((b) => b.getAttribute('aria-label') ?? b.textContent);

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
    expect(localStorage.getItem('hive.menu.collapsed.u1')).toBe('1');
  });
});

describe('TopBar layout', () => {
  it('with the menu collapsed keeps page actions left of a fixed right-most search cluster and has no New button', () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <TopBar item={null} collapsed onTogglePanel={() => {}} />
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
    expect(cluster?.contains(screen.getByRole('button', { name: shellMessages.t('sidebar.search') }))).toBe(true);
    expect(screen.queryByRole('button', { name: 'New' })).toBeNull();
  });

  it('keeps the search at the right end and leaves the bell to the open menu (D236)', () => {
    const { container } = render(<TopBar item={null} collapsed={false} onTogglePanel={() => {}} />);
    expect(buttonNames(container.querySelector('[data-top-bar-cluster="fixed"]'))).toEqual(['Preview', shellMessages.t('sidebar.search')]);
  });

  it('with the menu collapsed puts the open preview button directly left of the search and the bell right of it (D199)', () => {
    const { container } = render(<TopBar item={null} collapsed onTogglePanel={() => {}} />);
    expect(buttonNames(container.querySelector('[data-top-bar-cluster="fixed"]'))).toEqual(['Preview', shellMessages.t('sidebar.search'), 'Bell']);
    expect(runners.slots?.['shell.topbar.before-search']?.map((e) => e.id)).toEqual(['runners.open-previews']);
    expect(runners.slots?.['shell.topbar.end']).toBeUndefined();
  });

  it('keeps the same order on a phone, after the section name', () => {
    const { container } = render(<PhoneTopBar item={null} onOpenPanel={() => {}} />);
    expect(buttonNames(container)).toEqual([shellMessages.t('nav.menu'), 'Preview', shellMessages.t('nav.search'), 'Bell', shellMessages.t('nav.newMessage')]);
  });
});
