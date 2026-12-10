import { beforeEach, describe, expect, it } from 'vitest';
import { MessageSquare } from 'lucide-react';
import type { Project } from '@hive/contracts';
import type { NavItem, SidebarSection } from '@/module-api';
import { matchesShortcut, SHELL_SHORTCUTS } from '@/lib/shortcuts';
import { draftOf, projectPatch } from './EditProjectDialog';
import { sidebarSections } from './modules';
import { activeNavItem, resetSidebarCollapsedCache, toggleSidebarCollapsed } from './shell-layout';
import { sectionBlocks } from './Sidebar';
import { allNavItems, footerNavItems, mainNavItems, splitBottomNav, withSectionRoutes } from './TopNav';
import { FALLBACK_NAV_ITEM } from './core-sections';

const item = (to: string): NavItem => ({ to, label: to, icon: MessageSquare, order: 0 });

describe('bottom navigation', () => {
  it('keeps 4 items and moves the rest into "More"', () => {
    const items = ['/chat', '/tasks', '/workflows', '/automations', '/knowledge', '/marketplace', '/settings'].map(item);
    const { primary, more } = splitBottomNav(items);
    expect(primary.map((i) => i.to)).toEqual(['/chat', '/tasks', '/workflows', '/automations']);
    expect(more.map((i) => i.to)).toEqual(['/knowledge', '/marketplace', '/settings']);
    expect(splitBottomNav(items.slice(0, 5)).more).toEqual([]);
  });
});

describe('sidebar sections (PLQ-493)', () => {
  it("puts placement: 'footer' items in the footer list, not among the main sections", () => {
    const items = [item('/dashboard'), { ...item('/marketplace'), placement: 'footer' as const }];
    expect(mainNavItems(items).map((i) => i.to)).toEqual(['/dashboard']);
    expect(footerNavItems(items).map((i) => i.to)).toEqual(['/marketplace']);
  });

  it('orders the footer by `order`, whatever the list order', () => {
    const items = [
      { ...item('/support'), order: 1010, placement: 'footer' as const },
      { ...item('/marketplace'), order: 60, placement: 'footer' as const },
    ];
    expect(footerNavItems(items).map((i) => i.to)).toEqual(['/marketplace', '/support']);
  });

  it('stacks every section incl. Chat and Agents; Marketplace, Support and Settings go to the footer', () => {
    const main = mainNavItems().map((i) => i.to);
    expect(main).toEqual(expect.arrayContaining(['/dashboard', '/chat', '/agents', '/tasks', '/workflows', '/automations', '/knowledge', '/files']));
    expect(main).not.toContain('/settings');
    // PLQ-446: Marketplace sits at the bottom of the sidebar, next to the user menu
    expect(main).not.toContain('/marketplace');
    // PLQ-466: Support right below Marketplace; Ustawienia below Support, above the user menu
    expect(footerNavItems().map((i) => i.to)).toEqual(['/marketplace', '/support', '/settings']);
    // …and keeps its place everywhere else: the phone "More" sheet, the palette pages, the active state
    expect(splitBottomNav(allNavItems).more.map((i) => i.to)).toEqual(expect.arrayContaining(['/marketplace', '/support']));
    expect(activeNavItem('/support', allNavItems)?.to).toBe('/support');
    // D59: Support's pages are tabs on its screen, not sidebar rows
    expect(sectionBlocks('/support')).toEqual([]);
    expect(activeNavItem('/marketplace/item/agent/x', allNavItems)?.to).toBe('/marketplace');
    expect(main.indexOf('/chat')).toBeLessThan(main.indexOf('/agents'));
    // phone: Chat stays in the bottom bar (no conversation list without opening the drawer)
    expect(splitBottomNav(allNavItems).primary.map((i) => i.to)).toContain('/chat');
  });
});

describe('active section', () => {
  const items = [item('/dashboard'), { ...item('/chat'), match: ['/channels', '/canvas'] }, item('/agents'), item('/knowledge'), item('/settings')];
  const at = (path: string) => activeNavItem(path, items)?.to ?? null;

  it('matches the item path and its sub-pages', () => {
    expect(at('/chat')).toBe('/chat');
    expect(at('/chat/0b6c9f7e-3a7d-4c1e-9a55-1f2e3d4c5b6a')).toBe('/chat');
    expect(at('/agents/new')).toBe('/agents');
    expect(at('/knowledge/doc/x/edit')).toBe('/knowledge');
  });

  it('honours extra `match` prefixes and ignores look-alike paths', () => {
    expect(at('/channels/new')).toBe('/chat');
    expect(at('/canvas/abc')).toBe('/chat');
    expect(at('/agentsx')).toBeNull();
    expect(at('/people/u1')).toBeNull();
  });

  it('prefers the longest prefix', () => {
    const nested = [item('/knowledge'), item('/knowledge/code')];
    expect(activeNavItem('/knowledge/code', nested)?.to).toBe('/knowledge/code');
    expect(activeNavItem('/knowledge/memory', nested)?.to).toBe('/knowledge');
  });
});

describe('section sub-items', () => {
  const block = (id: string, nav: string, order: number): SidebarSection => ({ id, nav, order, component: () => null });

  it('picks only the blocks of the active section', () => {
    const blocks = [block('chat.unread', '/chat', 5), block('chat.channels', '/chat', 10), block('agents.list', '/agents', 10)];
    expect(sectionBlocks('/chat', blocks).map((b) => b.id)).toEqual(['chat.unread', 'chat.channels']);
    expect(sectionBlocks('/agents', blocks).map((b) => b.id)).toEqual(['agents.list']);
    expect(sectionBlocks('/dashboard', blocks)).toEqual([]);
    expect(sectionBlocks(null, blocks)).toEqual([]);
  });

  it('nests entity lists only under Chat, Tasks and Agents; every other section has tabs on its screen (D59, D80)', () => {
    expect(sectionBlocks('/chat').map((b) => b.id)).toEqual(['chat.pinned', 'chat.people', 'chat.unread', 'chat.channels', 'chat.dms']);
    expect(sectionBlocks('/tasks').map((b) => b.id)).toEqual(['tasks.boards']);
    expect(sectionBlocks('/agents').map((b) => b.id)).toEqual(['agents.sessions']);
    for (const item of allNavItems.filter((i) => !['/chat', '/tasks', '/agents'].includes(i.to))) expect(sectionBlocks(item.to), item.to).toEqual([]);
    // pages outside every section have none: the sidebar lists every section anyway
    expect(sectionBlocks(FALLBACK_NAV_ITEM.to)).toEqual([]);
  });

  it('attaches routes without a nav item of their own to a section (sectionRoutes)', () => {
    const at = (path: string) => activeNavItem(path, allNavItems)?.to ?? null;
    expect(at('/team')).toBe('/dashboard');
    expect(at('/import/claude-code')).toBe('/chat');
    expect(at('/people/u1')).toBe('/chat');
    expect(at('/home')).toBeNull();
    // PLQ-630 (D80): herdr / Orca / Rex sessions open from the Agents sidebar and stay in Agents (not the Dashboard)
    for (const path of ['/herdr/d1/herdr%3Adefault%3Aw1-p2', '/orca/d1/orca%3Alocal%3Ah1', '/rex/d1/rex%3Alocal%3Ab1', '/agents/runs/r1']) expect(at(path), path).toBe('/agents');
    expect(sectionBlocks(at('/herdr/d1/s1')).map((b) => b.id)).toEqual(['agents.sessions']);
    expect(withSectionRoutes([item('/dashboard'), item('/chat')], [{ path: '/team', nav: '/dashboard' }]).map((i) => i.match ?? [])).toEqual([['/team'], []]);
  });

  it('every block belongs to a section', () => {
    const navs = new Set(allNavItems.map((i) => i.to));
    for (const s of sidebarSections) expect(navs, s.id).toContain(s.nav);
  });
});

describe('collapsed sidebar', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSidebarCollapsedCache();
  });

  it('is remembered per user on this device', () => {
    toggleSidebarCollapsed('u1');
    expect(localStorage.getItem('hive.sidebar.collapsed.u1')).toBe('1');
    expect(localStorage.getItem('hive.sidebar.collapsed.u2')).toBeNull();
    resetSidebarCollapsedCache();
    toggleSidebarCollapsed('u1');
    expect(localStorage.getItem('hive.sidebar.collapsed.u1')).toBeNull();
  });

  it('⌘\\ / Ctrl+\\ is the toggle shortcut, not ⌘B (bold in text fields)', () => {
    const ev = (over: Partial<KeyboardEvent>) => ({ key: '\\', code: 'Backslash', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...over }) as KeyboardEvent;
    expect(matchesShortcut(ev({ metaKey: true }), 'mod+\\', true)).toBe(true);
    expect(matchesShortcut(ev({ ctrlKey: true }), 'mod+\\', false)).toBe(true);
    expect(matchesShortcut(ev({ metaKey: true, key: 'b', code: 'KeyB' }), 'mod+\\', true)).toBe(false);
    expect(SHELL_SHORTCUTS.map((s) => s.keys as string)).not.toContain('mod+b');
  });

  it('D61: there is no right sidebar, so no ⌥⌘\\ shortcut for it', () => {
    expect(SHELL_SHORTCUTS.map((s) => s.keys as string)).not.toContain('mod+alt+\\');
    expect(SHELL_SHORTCUTS.map((s) => s.id as string)).not.toContain('toggle-right-panel');
  });
});

describe('project edit dialog', () => {
  const project: Project = { id: 'p', orgId: 'o', name: 'Sklep', slug: 'sklep', description: '', settings: { githubRepo: 'acme/sklep' }, createdAt: '', archivedAt: null };
  it('sends only changed fields and clears settings with ""', () => {
    const d = draftOf(project);
    expect(projectPatch(project, d)).toEqual({});
    expect(projectPatch(project, { ...d, githubRepo: '', sentryProject: 'backend', name: ' Sklep 2 ' })).toEqual({ name: 'Sklep 2', settings: { githubRepo: '', sentryProject: 'backend' } });
  });
  it('with project repositories (PLQ-451) never sends the repository keys', () => {
    const d = draftOf(project);
    expect(projectPatch(project, { ...d, githubRepo: '', defaultBranch: 'x', sentryProject: 'backend' }, false)).toEqual({ settings: { sentryProject: 'backend' } });
  });
});
