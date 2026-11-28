import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('./session', () => ({ useSession: () => ({ user: { id: 'u1' } }) }));

import { matchesShortcut, SHELL_SHORTCUTS } from '@/lib/shortcuts';
import { registerTopBarSlot } from './top-bar-slots';
import { registerRightPanelHost, resetRightPanelState, RIGHT_PANEL_SHORTCUT, RightPanel, toggleActiveRightPanel, useRightPanel } from './right-panel';

function mockViewport(desktop: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: desktop,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

function mountShell() {
  const bar = document.createElement('div');
  const host = document.createElement('div');
  document.body.append(bar, host);
  const slot = registerTopBarSlot('panel');
  act(() => {
    slot(bar);
    registerRightPanelHost(host);
  });
  return {
    bar,
    host,
    unmount: () => {
      act(() => {
        slot(null);
        registerRightPanelHost(null);
      });
      bar.remove();
      host.remove();
    },
  };
}

function PhoneButton() {
  const panel = useRightPanel('agent');
  return panel.desktop ? null : (
    <button type="button" onClick={panel.toggle}>
      Profil
    </button>
  );
}

function Page() {
  return (
    <>
      <PhoneButton />
      <RightPanel id="agent" title="Profil agenta">
        <button type="button">W panelu</button>
      </RightPanel>
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  resetRightPanelState();
});

describe('RightPanel (desktop)', () => {
  it('is hidden by default, opens from the top-bar toggle and remembers it per user', () => {
    mockViewport(true);
    const shell = mountShell();
    render(<Page />);
    const toggle = screen.getByRole('button', { name: 'Pokaż panel' });
    expect(shell.bar.contains(toggle)).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('title')).toContain('Profil agenta');
    const aside = shell.host.querySelector('aside')!;
    expect(aside.hasAttribute('inert')).toBe(true);

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-label')).toBe('Ukryj panel');
    expect(aside.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(aside);
    expect(localStorage.getItem('hive.rightPanel.open.agent.u1')).toBe('1');
    shell.unmount();
  });

  it('Esc inside closes it and returns focus to the toggle', () => {
    mockViewport(true);
    localStorage.setItem('hive.rightPanel.open.agent.u1', '1');
    const shell = mountShell();
    render(<Page />);
    const inner = screen.getByRole('button', { name: 'W panelu' });
    inner.focus();
    fireEvent.keyDown(inner, { key: 'Escape' });
    const toggle = screen.getByRole('button', { name: 'Pokaż panel' });
    expect(document.activeElement).toBe(toggle);
    expect(localStorage.getItem('hive.rightPanel.open.agent.u1')).toBeNull();
    shell.unmount();
  });

  it('the shortcut toggles the panel on screen, and does nothing without one', () => {
    mockViewport(true);
    expect(toggleActiveRightPanel('u1')).toBe(false);
    const shell = mountShell();
    render(<Page />);
    act(() => void toggleActiveRightPanel('u1'));
    expect(screen.getByRole('button', { name: 'Ukryj panel' })).toBeTruthy();
    act(() => void toggleActiveRightPanel('u1'));
    expect(screen.getByRole('button', { name: 'Pokaż panel' })).toBeTruthy();
    shell.unmount();
  });
});

describe('RightPanel (phone)', () => {
  it('has no top-bar toggle; the page button opens it as a sheet', () => {
    mockViewport(false);
    const shell = mountShell();
    render(<Page />);
    expect(shell.bar.textContent).toBe('');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Profil' }));
    const dialog = screen.getByRole('dialog', { name: 'Profil agenta' });
    expect(dialog.textContent).toContain('W panelu');
    // not remembered: a sheet shouldn't pop up on the next visit
    expect(localStorage.getItem('hive.rightPanel.open.agent.u1')).toBeNull();
    shell.unmount();
  });
});

describe('right panel shortcut', () => {
  it('is listed in the help and does not collide with ⌘\\', () => {
    expect(SHELL_SHORTCUTS.some((s) => s.keys === RIGHT_PANEL_SHORTCUT)).toBe(true);
    const event = { key: '«', code: 'Backslash', metaKey: true, ctrlKey: false, altKey: true, shiftKey: false };
    expect(matchesShortcut(event, RIGHT_PANEL_SHORTCUT, true)).toBe(true);
    expect(matchesShortcut(event, 'mod+\\', true)).toBe(false);
    expect(matchesShortcut({ ...event, altKey: false, key: '\\' }, RIGHT_PANEL_SHORTCUT, true)).toBe(false);
  });
});
