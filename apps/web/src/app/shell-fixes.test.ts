import { beforeEach, describe, expect, it } from 'vitest';
import { MessageSquare } from 'lucide-react';
import type { Project } from '@hive/contracts';
import type { NavItem, SidebarSection } from '@/module-api';
import { matchesShortcut, SHELL_SHORTCUTS } from '@/lib/shortcuts';
import { draftOf, projectPatch } from './project-draft';
import { sidebarSections } from './modules';
import { resetPanelCollapsedCache, togglePanelCollapsed } from './shell/layout';
import { menuGroups, activeNavItem, activeView, allNavItems, footerNavItems, HELP_NAV_ITEM, mainNavItems, moreEntries, sectionBlocks, splitBottomNav, withSectionRoutes } from './shell/nav';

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

describe('rail sections (PLQ-493, D113)', () => {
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

  it('stacks every section incl. Chat and Agents; Marketplace, Help and Settings go to the bottom of the rail', () => {
    const main = mainNavItems().map((i) => i.to);
    expect(main).toEqual(expect.arrayContaining(['/dashboard', '/chat', '/agents', '/tasks', '/workflows', '/automations', '/knowledge', '/files']));
    expect(main).not.toContain('/settings');
    expect(main).not.toContain('/marketplace');
    expect(footerNavItems().map((i) => i.to)).toEqual(['/marketplace', '/support', '/settings']);
    expect(splitBottomNav(allNavItems).more.map((i) => i.to)).toEqual(expect.arrayContaining(['/marketplace', '/support']));
    expect(activeNavItem('/support', allNavItems)?.to).toBe('/support');
    expect(activeNavItem('/whats-new', allNavItems)).toBe(HELP_NAV_ITEM);
    expect(sectionBlocks('/support')).toEqual([]);
    expect(moreEntries([HELP_NAV_ITEM]).map((e) => e.to)).toEqual(['/support', '/whats-new']);
    expect(activeNavItem('/marketplace/item/agent/x', allNavItems)?.to).toBe('/marketplace');
    expect(main.indexOf('/chat')).toBeLessThan(main.indexOf('/tasks'));
    expect(main.indexOf('/tasks')).toBeLessThan(main.indexOf('/agents'));
    expect(splitBottomNav(allNavItems).primary.map((i) => i.to)).toEqual(['/dashboard', '/chat', '/tasks', '/agents']);
    expect(splitBottomNav(allNavItems).more.map((i) => i.to)).toContain('/review');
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

  it('the menu holds the agents, channels and messages; an open section adds only its own list (D236)', () => {
    const shown = (nav: string) => sectionBlocks(nav).map((b) => [b.id, b.show]);
    expect(shown('/agents')).toEqual([
      ['chat.pinned', 'always'],
      ['agents.sessions', undefined],
    ]);
    expect(shown('/chat')).toEqual([
      ['chat.unread', 'always'],
      ['chat.channels', 'always'],
      ['chat.dms', 'always'],
    ]);
    expect(shown('/review')).toEqual([['agents.review-queue', 'detail']]);
    expect(shown('/automations')).toEqual([['automations.list', 'detail']]);
    expect(shown('/workflows')).toEqual([['workflows.recent-runs', 'detail']]);
    for (const nav of ['/dashboard', '/tasks', '/knowledge', '/files', '/marketplace', '/settings', '*']) expect(sectionBlocks(nav), nav).toEqual([]);
  });

  it('splits the sections into rows, More and the headed groups, Agents before Chat (D236)', () => {
    const { rows, more, sections } = menuGroups(mainNavItems(allNavItems));
    const paths = (items: { to: string }[]) => items.map((i) => i.to);
    expect(paths(rows)).toEqual(['/dashboard', '/tasks', '/review', '/workflows', '/automations']);
    expect(paths(more)).toEqual(['/knowledge', '/files']);
    expect(paths(sections)).toEqual(['/agents', '/chat']);
  });

  it('marks the view whose path and search match best', () => {
    const views = [
      { to: '/workflows', id: 'list' },
      { to: '/workflows', id: 'runs', search: { tab: 'runs' } },
      { to: '/knowledge', id: 'docs' },
      { to: '/knowledge/code', id: 'code' },
    ];
    const at = (path: string, search: Record<string, unknown> = {}) => activeView(views, path, search)?.id ?? null;
    expect(at('/workflows')).toBe('list');
    expect(at('/workflows', { tab: 'runs' })).toBe('runs');
    expect(at('/workflows/w1')).toBe('list');
    expect(at('/knowledge/code')).toBe('code');
    expect(at('/knowledge/doc/x')).toBe('docs');
    expect(at('/tasks')).toBeNull();
  });

  it('never marks an action row (Keyboard shortcuts, First steps) as the current view (PLQ-719)', () => {
    const views = [
      { to: '/support', id: 'support' },
      { to: '/support', id: 'shortcuts', onSelect: () => {} },
      { to: '/dashboard', id: 'first-steps', onSelect: () => {} },
    ];
    expect(activeView(views, '/support', {})?.id).toBe('support');
    expect(activeView(views, '/dashboard', {})).toBeNull();
  });

  it('marks the view a detail route belongs to (NavView.match)', () => {
    const views = [
      { to: '/workflows', id: 'list' },
      { to: '/workflows', id: 'runs', search: { tab: 'runs' }, match: ['/workflows/runs'] },
      { to: '/marketplace', id: 'all' },
      { to: '/marketplace', id: 'agent', search: { tab: 'agent' }, match: ['/marketplace/item/agent'] },
    ];
    const at = (path: string, search: Record<string, unknown> = {}) => activeView(views, path, search)?.id ?? null;
    expect(at('/workflows/runs/r1')).toBe('runs');
    expect(at('/workflows/w1')).toBe('list');
    expect(at('/workflows')).toBe('list');
    expect(at('/marketplace/item/agent/bug-triager')).toBe('agent');
    expect(at('/marketplace/item/skill/review')).toBe('all');
    expect(at('/marketplace', { tab: 'agent' })).toBe('agent');
  });

  it('attaches routes without a nav item of their own to a section (sectionRoutes)', () => {
    const at = (path: string) => activeNavItem(path, allNavItems)?.to ?? null;
    expect(at('/team')).toBe('/dashboard');
    expect(at('/import/claude-code')).toBe('/chat');
    expect(at('/people/u1')).toBe('/chat');
    expect(at('/home')).toBeNull();
    for (const path of ['/herdr/d1/herdr%3Adefault%3Aw1-p2', '/orca/d1/orca%3Alocal%3Ah1', '/rex/d1/rex%3Alocal%3Ab1', '/agents/runs/r1']) expect(at(path), path).toBe('/agents');
    expect(sectionBlocks(at('/herdr/d1/s1')).map((b) => b.id)).toEqual(['chat.pinned', 'agents.sessions']);
    expect(withSectionRoutes([item('/dashboard'), item('/chat')], [{ path: '/team', nav: '/dashboard' }]).map((i) => i.match ?? [])).toEqual([['/team'], []]);
  });

  it('every block belongs to a section', () => {
    const navs = new Set(allNavItems.map((i) => i.to));
    for (const s of sidebarSections) expect(navs, s.id).toContain(s.nav);
  });
});

describe('collapsed menu', () => {
  beforeEach(() => {
    localStorage.clear();
    resetPanelCollapsedCache();
  });

  it('is remembered per user on this device', () => {
    togglePanelCollapsed('u1');
    expect(localStorage.getItem('hive.menu.collapsed.u1')).toBe('1');
    expect(localStorage.getItem('hive.menu.collapsed.u2')).toBeNull();
    resetPanelCollapsedCache();
    togglePanelCollapsed('u1');
    expect(localStorage.getItem('hive.menu.collapsed.u1')).toBeNull();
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
  const project: Project = { id: 'p', orgId: 'o', name: 'Sklep', slug: 'sklep', description: '', settings: { githubRepo: 'acme/sklep', linearTeamId: 'ENG' }, createdAt: '', archivedAt: null };
  it('sends only changed fields and clears settings with ""', () => {
    const d = draftOf(project);
    expect(projectPatch(project, d)).toEqual({});
    expect(projectPatch(project, { ...d, linearTeamId: '', sentryProject: 'backend', name: ' Sklep 2 ' })).toEqual({ name: 'Sklep 2', settings: { linearTeamId: '', sentryProject: 'backend' } });
  });
});
