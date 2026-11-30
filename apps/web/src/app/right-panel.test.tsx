import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MessageSquare } from 'lucide-react';
import type { NavItem, RightSidebarSection } from '@/module-api';

const route = vi.hoisted(() => ({ pathname: '/agents/a1' }));
vi.mock('./session', () => ({ useSession: () => ({ user: { id: 'u1' } }) }));
vi.mock('@tanstack/react-router', () => ({
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: route.pathname } }),
}));
vi.mock('./modules', () => ({
  rightSidebarSections: [
    { id: 'knowledge.doc', nav: '/knowledge', order: 10, match: (p: string) => p.startsWith('/knowledge/doc/'), title: 'Szczegóły dokumentu', component: () => <p>Linki dokumentu</p> },
  ] satisfies RightSidebarSection[],
}));

import { matchesShortcut, SHELL_SHORTCUTS } from '@/lib/shortcuts';
import { resetRightPanelState, RIGHT_PANEL_SHORTCUT, RightPanel, toggleRightSidebar, useRightSidebarOpen } from './right-panel';
import { rightBlocks, RightSidebar, RightSidebarPhoneButton, RightSidebarToggle } from './RightSidebar';

const section = (to: string, label: string): NavItem => ({ to, label, icon: MessageSquare, order: 0 });
const AGENTS = section('/agents', 'Agenty');

function mockViewport(desktop: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: desktop, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
}

/** a page that moves its details into the sidebar and keeps a stand-in while it's closed */
function Page() {
  const inSidebar = useRightSidebarOpen();
  return (
    <>
      {!inSidebar && <p>Na stronie</p>}
      <RightPanel title="Profil agenta">
        <button type="button">W panelu</button>
      </RightPanel>
    </>
  );
}

function Shell({ nav = AGENTS, page = true }: { nav?: NavItem; page?: boolean }) {
  return (
    <>
      <RightSidebarToggle section={nav} />
      <RightSidebarPhoneButton />
      {page && <Page />}
      <RightSidebar section={nav} />
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  resetRightPanelState();
  route.pathname = '/agents/a1';
});

describe('right sidebar (desktop)', () => {
  it('is on every screen, hidden by default; the toggle opens it and it is remembered per user', () => {
    mockViewport(true);
    render(<Shell />);
    const toggle = screen.getByRole('button', { name: 'Pokaż panel opcji' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('title')).toContain('Profil agenta');
    expect(screen.getByText('Na stronie')).toBeTruthy();
    expect(screen.queryByText('W panelu')).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('heading', { name: 'Profil agenta' })).toBeTruthy();
    expect(screen.getByText('W panelu')).toBeTruthy();
    // the page's stand-in steps aside while the sidebar shows the content
    expect(screen.queryByText('Na stronie')).toBeNull();
    expect(document.activeElement?.id).toBe('right-sidebar');
    expect(localStorage.getItem('hive.rightSidebar.open.u1')).toBe('1');
  });

  it('Esc inside closes it and returns focus to the toggle', () => {
    mockViewport(true);
    localStorage.setItem('hive.rightSidebar.open.u1', '1');
    render(<Shell />);
    const inner = screen.getByRole('button', { name: 'W panelu' });
    inner.focus();
    fireEvent.keyDown(inner, { key: 'Escape' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Pokaż panel opcji' }));
    expect(localStorage.getItem('hive.rightSidebar.open.u1')).toBeNull();
  });

  it('⌥⌘\\ toggles it on any screen', () => {
    mockViewport(true);
    render(<Shell page={false} />);
    act(() => toggleRightSidebar('u1'));
    expect(screen.getByRole('button', { name: 'Ukryj panel opcji' })).toBeTruthy();
    act(() => toggleRightSidebar('u1'));
    expect(screen.getByRole('button', { name: 'Pokaż panel opcji' })).toBeTruthy();
  });

  it('shows a neutral empty state on a screen without right-panel content, titled by the section', () => {
    mockViewport(true);
    localStorage.setItem('hive.rightSidebar.open.u1', '1');
    route.pathname = '/files';
    render(<Shell nav={section('/files', 'Pliki')} page={false} />);
    expect(screen.getByRole('heading', { name: 'Pliki' })).toBeTruthy();
    expect(screen.getByText('Brak dodatkowych opcji dla tego widoku')).toBeTruthy();
  });

  it('shows the blocks a module registered for the section and path', () => {
    mockViewport(true);
    localStorage.setItem('hive.rightSidebar.open.u1', '1');
    route.pathname = '/knowledge/doc/d1';
    render(<Shell nav={section('/knowledge', 'Wiedza')} page={false} />);
    expect(screen.getByRole('heading', { name: 'Szczegóły dokumentu' })).toBeTruthy();
    expect(screen.getByText('Linki dokumentu')).toBeTruthy();
    expect(screen.queryByText('Brak dodatkowych opcji dla tego widoku')).toBeNull();
  });
});

describe('right sidebar blocks', () => {
  const block = (id: string, nav: string, match?: (p: string) => boolean): RightSidebarSection => ({ id, nav, order: 0, component: () => null, ...(match ? { match } : {}) });
  it('picks the section’s blocks whose `match` accepts the path', () => {
    const blocks = [block('a', '/knowledge', (p) => p.startsWith('/knowledge/doc/')), block('b', '/knowledge'), block('c', '/agents')];
    expect(rightBlocks('/knowledge', '/knowledge/doc/x', blocks).map((b) => b.id)).toEqual(['a', 'b']);
    expect(rightBlocks('/knowledge', '/knowledge', blocks).map((b) => b.id)).toEqual(['b']);
    expect(rightBlocks(null, '/x', blocks)).toEqual([]);
  });
});

describe('right sidebar (phone)', () => {
  it('opens as a sheet from the header button, not remembered; the page keeps its stand-in', () => {
    mockViewport(false);
    render(<Shell />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Panel opcji' }));
    const dialog = screen.getByRole('dialog', { name: 'Profil agenta' });
    expect(dialog.textContent).toContain('W panelu');
    expect(screen.getByText('Na stronie')).toBeTruthy();
    expect(localStorage.getItem('hive.rightSidebar.open.u1')).toBeNull();
  });
});

describe('right sidebar shortcut', () => {
  it('is listed in the help and does not collide with ⌘\\', () => {
    expect(SHELL_SHORTCUTS.some((s) => s.keys === RIGHT_PANEL_SHORTCUT)).toBe(true);
    const event = { key: '«', code: 'Backslash', metaKey: true, ctrlKey: false, altKey: true, shiftKey: false };
    expect(matchesShortcut(event, RIGHT_PANEL_SHORTCUT, true)).toBe(true);
    expect(matchesShortcut(event, 'mod+\\', true)).toBe(false);
    expect(matchesShortcut({ ...event, altKey: false, key: '\\' }, RIGHT_PANEL_SHORTCUT, true)).toBe(false);
  });
});
