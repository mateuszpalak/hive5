import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { SidebarGroup } from '@hive/contracts';

let agents: { id: string; name: string; status: string }[] = [];
let approvals: { agentId: string }[] = [];
let groups: SidebarGroup[] = [];
let collapsed: string[] = [];
vi.mock('./api', () => ({ useAgents: () => ({ data: agents, isLoading: false }), useApprovals: () => ({ data: approvals }) }));
vi.mock('./components', () => ({ AgentAvatar: () => <span /> }));
vi.mock('./Peek', () => ({ AgentPeek: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) => select({ location: { pathname: '/agents' } }),
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await import('@/app/sidebar-parts')),
  ...(await import('@/app/SidebarTree')),
  ...(await import('@/app/sidebar-groups')),
  useSidebarGroups: () => ({
    layout: { scope: 'agents', groups, collapsed, source: 'personal', orgDefault: null },
    groups,
    isCollapsed: (id: string) => collapsed.includes(id),
    setCollapsed: vi.fn(),
    setGroups: vi.fn(),
    resetToDefault: vi.fn(),
    publishDefault: vi.fn(),
    canPublish: true,
  }),
}));

import { AgentsSection } from './Sidebar';

afterEach(() => {
  cleanup();
  groups = [];
  collapsed = [];
  approvals = [];
});

const labels = (el: HTMLElement) =>
  within(el)
    .getAllByRole('treeitem')
    .map((r) => r.getAttribute('aria-label'));

describe('agent groups (U8)', () => {
  it('puts working agents in „Pracują teraz” on top, the rest in their groups', () => {
    agents = [
      { id: 'a1', name: 'Pisarka', status: 'idle' },
      { id: 'a2', name: 'Kodzik', status: 'working' },
      { id: 'a3', name: 'Tester', status: 'idle' },
      { id: 'a4', name: 'Planista', status: 'idle' },
    ];
    groups = [{ id: 'eng', name: 'Inżynieria', items: ['a2', 'a3'] }];
    render(<AgentsSection />);
    const heads = screen.getAllByRole('treeitem').filter((el) => el.getAttribute('aria-level') === '1');
    expect(heads.map((h) => h.getAttribute('aria-label'))).toEqual(['Pracują teraz', 'Inżynieria', 'Pozostałe agenty']);
    expect(labels(heads[0]!)).toEqual(['Kodzik']);
    expect(labels(heads[1]!)).toEqual(['Tester']);
    expect(labels(heads[2]!)).toEqual(['Pisarka', 'Planista']);
  });

  it('a collapsed group counts the agents waiting for you', () => {
    agents = [
      { id: 'a1', name: 'Pisarka', status: 'blocked' },
      { id: 'a2', name: 'Tester', status: 'idle' },
    ];
    approvals = [{ agentId: 'a2' }];
    groups = [{ id: 'prod', name: 'Produkt', items: ['a1', 'a2'] }];
    collapsed = ['prod'];
    render(<AgentsSection />);
    expect(screen.getByRole('treeitem', { name: 'Produkt, 2 agenty czekają na Ciebie' })).toBeTruthy();
    expect(screen.queryByText('Tester')).toBeNull();
  });
});
