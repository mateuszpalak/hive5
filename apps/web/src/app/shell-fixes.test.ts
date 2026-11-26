import { describe, expect, it } from 'vitest';
import { MessageSquare } from 'lucide-react';
import type { Project } from '@hive/contracts';
import type { NavItem } from '@/module-api';
import { draftOf, projectPatch } from './EditProjectDialog';
import { splitBottomNav } from './TopNav';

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

describe('project edit dialog', () => {
  const project: Project = { id: 'p', orgId: 'o', name: 'Sklep', slug: 'sklep', description: '', settings: { githubRepo: 'acme/sklep' }, createdAt: '', archivedAt: null };
  it('sends only changed fields and clears settings with ""', () => {
    const d = draftOf(project);
    expect(projectPatch(project, d)).toEqual({});
    expect(projectPatch(project, { ...d, githubRepo: '', sentryProject: 'backend', name: ' Sklep 2 ' })).toEqual({ name: 'Sklep 2', settings: { githubRepo: '', sentryProject: 'backend' } });
  });
});
