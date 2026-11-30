import { beforeEach, describe, expect, it } from 'vitest';
import { MessageSquare } from 'lucide-react';
import type { Project } from '@hive/contracts';
import type { NavItem, SidebarSection } from '@/module-api';
import { matchesShortcut, SHELL_SHORTCUTS } from '@/lib/shortcuts';
import { draftOf, projectPatch } from './EditProjectDialog';
import { sidebarSections } from './modules';
import { activeNavItem, resetSidebarCollapsedCache, toggleSidebarCollapsed } from './shell-layout';
import { sectionBlocks } from './Sidebar';
import { allNavItems, railFooterNavItems, railNavItems, splitBottomNav, withSectionRoutes } from './TopNav';
import { FALLBACK_NAV_ITEM } from './core-sections';

const item = (to: string): NavItem => ({ to, label: to, icon: MessageSquare, order: 0 });

describe('bottom navigation', () => {
  it('keeps 4 items and moves the rest into "Więcej"', () => {
    const items = ['/chat', '/tasks', '/workflows', '/automations', '/knowledge', '/marketplace', '/settings'].map(item);
    const { primary, more } = splitBottomNav(items);
    expect(primary.map((i) => i.to)).toEqual(['/chat', '/tasks', '/workflows', '/automations']);
    expect(more.map((i) => i.to)).toEqual(['/knowledge', '/marketplace', '/settings']);
    expect(splitBottomNav(items.slice(0, 5)).more).toEqual([]);
  });
});

describe('icon rail', () => {
  it('leaves out items marked rail: false (Ustawienia: in the user menu, PLQ-447)', () => {
    const items = [item('/dashboard'), item('/chat'), item('/tasks'), { ...item('/settings'), rail: false as const }];
    expect(railNavItems(items).map((i) => i.to)).toEqual(['/dashboard', '/chat', '/tasks']);
  });

  it("puts rail: 'footer' items in the footer list, not in the section stack", () => {
    const items = [item('/dashboard'), { ...item('/marketplace'), rail: 'footer' as const }, { ...item('/settings'), rail: false as const }];
    expect(railNavItems(items).map((i) => i.to)).toEqual(['/dashboard']);
    expect(railFooterNavItems(items).map((i) => i.to)).toEqual(['/marketplace']);
  });

  it('orders the footer by `order`, whatever the list order', () => {
    const items = [
      { ...item('/support'), order: 1010, rail: 'footer' as const },
      { ...item('/marketplace'), order: 60, rail: 'footer' as const },
    ];
    expect(railFooterNavItems(items).map((i) => i.to)).toEqual(['/marketplace', '/support']);
  });

  it('stacks every section incl. Czat and Agenci; Marketplace, Support and Ustawienia go to the footer', () => {
    const rail = railNavItems().map((i) => i.to);
    expect(rail).toEqual(expect.arrayContaining(['/dashboard', '/chat', '/agents', '/tasks', '/workflows', '/automations', '/knowledge', '/files']));
    expect(rail).not.toContain('/settings');
    // PLQ-446: Marketplace sits at the bottom of the rail, next to the user menu
    expect(rail).not.toContain('/marketplace');
    // PLQ-466: Support right below Marketplace; Ustawienia below Support, above the user menu
    expect(railFooterNavItems().map((i) => i.to)).toEqual(['/marketplace', '/support', '/settings']);
    // …and keeps its place everywhere else: the phone "Więcej" sheet, the palette pages, the active state
    expect(splitBottomNav(allNavItems).more.map((i) => i.to)).toEqual(expect.arrayContaining(['/marketplace', '/support']));
    expect(activeNavItem('/support', allNavItems)?.to).toBe('/support');
    // PLQ-445: the Support section has its own sidebar block
    expect(sectionBlocks('/support').map((b) => b.id)).toEqual(['support.nav']);
    expect(activeNavItem('/marketplace/item/agent/x', allNavItems)?.to).toBe('/marketplace');
    expect(rail.indexOf('/chat')).toBeLessThan(rail.indexOf('/agents'));
    // phone: Czat stays in the bottom bar (no conversation list without opening the drawer)
    expect(splitBottomNav(allNavItems).primary.map((i) => i.to)).toContain('/chat');
  });
});

describe('active rail section', () => {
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

describe('section sidebar blocks', () => {
  const block = (id: string, nav: string, order: number): SidebarSection => ({ id, nav, order, component: () => null });

  it('picks only the blocks of the active section', () => {
    const blocks = [block('chat.unread', '/chat', 5), block('chat.channels', '/chat', 10), block('agents.list', '/agents', 10)];
    expect(sectionBlocks('/chat', blocks).map((b) => b.id)).toEqual(['chat.unread', 'chat.channels']);
    expect(sectionBlocks('/agents', blocks).map((b) => b.id)).toEqual(['agents.list']);
    expect(sectionBlocks('/dashboard', blocks)).toEqual([]);
    expect(sectionBlocks(null, blocks)).toEqual([]);
  });

  it('gives every section a sidebar (PLQ-445), Ustawienia and pages outside every section included', () => {
    expect(sectionBlocks('/chat').map((b) => b.id)).toEqual(['chat.unread', 'chat.channels', 'chat.dms']);
    expect(sectionBlocks('/agents').map((b) => b.id)).toEqual(['agents.views', 'agents.list']);
    expect(sectionBlocks('/knowledge').map((b) => b.id)).toEqual(['knowledge.pages', 'knowledge.tree']);
    expect(sectionBlocks('/dashboard').map((b) => b.id)).toEqual(['dashboard.views', 'team.link']);
    expect(sectionBlocks('/settings').map((b) => b.id)).toEqual(['settings.tabs']);
    for (const item of allNavItems) expect(sectionBlocks(item.to).length, item.to).toBeGreaterThan(0);
    expect(sectionBlocks(FALLBACK_NAV_ITEM.to).map((b) => b.id)).toEqual(['core.sections']);
  });

  it('attaches routes without a rail item to a section (sectionRoutes)', () => {
    const at = (path: string) => activeNavItem(path, allNavItems)?.to ?? null;
    expect(at('/team')).toBe('/dashboard');
    expect(at('/import/claude-code')).toBe('/chat');
    expect(at('/people/u1')).toBe('/chat');
    expect(at('/home')).toBeNull();
    expect(withSectionRoutes([item('/dashboard'), item('/chat')], [{ path: '/team', nav: '/dashboard' }]).map((i) => i.match ?? [])).toEqual([['/team'], []]);
  });

  it('every block belongs to a section', () => {
    const navs = new Set(allNavItems.map((i) => i.to));
    for (const s of sidebarSections) expect(navs, s.id).toContain(s.nav);
  });
});

describe('collapsed section sidebar', () => {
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

  it('⌘\\ / Ctrl+\\ is the toggle shortcut — not ⌘B (bold in text fields)', () => {
    const ev = (over: Partial<KeyboardEvent>) => ({ key: '\\', code: 'Backslash', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...over }) as KeyboardEvent;
    expect(matchesShortcut(ev({ metaKey: true }), 'mod+\\', true)).toBe(true);
    expect(matchesShortcut(ev({ ctrlKey: true }), 'mod+\\', false)).toBe(true);
    expect(matchesShortcut(ev({ metaKey: true, key: 'b', code: 'KeyB' }), 'mod+\\', true)).toBe(false);
    expect(SHELL_SHORTCUTS.map((s) => s.keys as string)).not.toContain('mod+b');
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
