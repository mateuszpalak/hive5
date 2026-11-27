import { describe, expect, it } from 'vitest';
import { MessageSquare } from 'lucide-react';
import type { Project } from '@hive/contracts';
import type { NavItem } from '@/module-api';
import { draftOf, projectPatch } from './EditProjectDialog';
import { allNavItems, sidebarNavItems, splitBottomNav } from './TopNav';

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

describe('desktop sidebar navigation (PLQ-408)', () => {
  it('leaves out items the sidebar reaches another way', () => {
    const items = [item('/dashboard'), { ...item('/chat'), sidebar: false as const }, item('/tasks'), { ...item('/settings'), sidebar: false as const }];
    expect(sidebarNavItems(items).map((i) => i.to)).toEqual(['/dashboard', '/tasks']);
  });

  it('hides Czat and Ustawienia from the sidebar but keeps them for the phone bar, ⌘K and the home page', () => {
    const all = allNavItems.map((i) => i.to);
    const sidebar = sidebarNavItems(allNavItems).map((i) => i.to);
    expect(all).toEqual(expect.arrayContaining(['/chat', '/settings']));
    expect(sidebar).not.toContain('/chat');
    expect(sidebar).not.toContain('/settings');
    expect(sidebar.length).toBeGreaterThan(0);
    // phone: Czat stays first in the bottom bar (no conversation list without opening the drawer)
    expect(splitBottomNav(allNavItems).primary.map((i) => i.to)).toContain('/chat');
  });
});

describe('project edit dialog', () => {
  const project: Project = { id: 'p', orgId: 'o', name: 'Sklep', slug: 'sklep', description: '', settings: { githubRepo: 'acme/sklep' }, createdAt: '', archivedAt: null };
  it('sends only changed fields and clears settings with ""', () => {
    const d = draftOf(project);
    expect(projectPatch(project, d)).toEqual({});
    expect(projectPatch(project, { ...d, githubRepo: '', sentryProject: 'backend', name: ' Sklep 2 ' })).toEqual({ name: 'Sklep 2', settings: { githubRepo: '', sentryProject: 'backend' } });
  });
});
