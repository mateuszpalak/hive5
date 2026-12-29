import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { SidebarGroup } from '@hive/contracts';
import { REST_GROUP } from '@/app/sidebar-groups';
import type { AgentDetails } from './types';

let groups: SidebarGroup[] = [];
let collapsed: string[] = [];
const setGroups = vi.fn();
const setCollapsed = vi.fn();
const publishDefault = vi.fn(() => Promise.resolve());
vi.mock('./components', () => ({ AgentAvatar: () => <span />, AgentStatusBadge: ({ status }: { status: string }) => <span>{status}</span> }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  PageMenu: (await import('@/app/shell/PageBar')).PageMenu,
  ...(await import('@/app/SidebarTree')),
  ...(await import('@/app/sidebar-groups')),
  useSidebarGroups: () => ({
    layout: { scope: 'agents', groups, collapsed, source: 'personal', orgDefault: null },
    groups,
    isCollapsed: (id: string) => collapsed.includes(id),
    setCollapsed,
    setGroups,
    resetToDefault: vi.fn(),
    publishDefault,
    canPublish: true,
  }),
  usePinnedAgents: () => ({ pinned: [], isPinned: () => false, setPinned: vi.fn() }),
  pinAgentMenuItem: () => ({ label: 'Pin to sidebar', onSelect: vi.fn() }),
}));

import { AgentGroups, agentBlocks } from './AgentGroups';

const agent = (id: string, name: string): AgentDetails =>
  ({ id, name, status: 'idle', role: '', description: '', traits: [], skills: [], model: 'sonnet', permissions: 'ask_first', source: 'local', lastRunAt: null }) as unknown as AgentDetails;

afterEach(() => {
  cleanup();
  groups = [];
  collapsed = [];
  setGroups.mockReset();
  setCollapsed.mockReset();
  publishDefault.mockClear();
});

const headings = () => screen.getAllByRole('heading', { level: 2 }).map((h) => within(h).queryByRole('button')?.getAttribute('aria-label') ?? h.textContent);
const cardsIn = (group: string) =>
  within(screen.getByRole('region', { name: group }))
    .queryAllByRole('heading', { level: 3 })
    .map((h) => h.textContent);

describe('agent groups on the overview (U8, D59)', () => {
  const team = [agent('a1', 'Pisarka'), agent('a2', 'Kodzik'), agent('a3', 'Tester'), agent('a4', 'Planista')];

  it('shows the groups in order and the ungrouped agents last', () => {
    groups = [{ id: 'eng', name: 'Inżynieria', items: ['a2', 'a3'] }];
    render(<AgentGroups agents={team} query="" />);
    expect(headings()).toEqual(['Inżynieria, 2 agenty', 'Pozostałe agenty, 2 agenty']);
    expect(cardsIn('Inżynieria')).toEqual(['Kodzik', 'Tester']);
    expect(cardsIn('Pozostałe agenty')).toEqual(['Pisarka', 'Planista']);
  });

  it('one group alone has no visible heading and is never collapsed', () => {
    collapsed = [REST_GROUP];
    render(<AgentGroups agents={[agent('a1', 'Pisarka')]} query="" />);
    expect(screen.queryByRole('button', { name: /Wszystkie agenty/ })).toBeNull();
    expect(cardsIn('Wszystkie agenty')).toEqual(['Pisarka']);
    expect(screen.getByRole('button', { name: 'Pisarka' })).toBeTruthy();
  });

  it('below the agents at work the rest is called "Pozostałe agenty", and disappears when everybody works', () => {
    const { rerender } = render(<AgentGroups agents={team} belowWork query="" />);
    expect(headings()).toEqual(['Pozostałe agenty, 4 agenty']);
    rerender(<AgentGroups agents={[]} belowWork query="" />);
    expect(screen.queryAllByRole('heading', { level: 2 })).toEqual([]);
  });

  it('"Przenieś do grupy" in the card menu moves the agent', () => {
    groups = [{ id: 'eng', name: 'Inżynieria', items: [] }];
    render(<AgentGroups agents={[agent('a1', 'Pisarka')]} query="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Opcje: Pisarka' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Inżynieria/ }));
    expect(setGroups).toHaveBeenCalledWith([{ id: 'eng', name: 'Inżynieria', items: ['a1'] }]);
  });

  it('Alt+arrow moves a card inside its group; Shift+F10 opens its menu', () => {
    groups = [{ id: 'eng', name: 'Inżynieria', items: ['a1', 'a3'] }];
    render(<AgentGroups agents={team} query="" />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Pisarka' }), { key: 'ArrowDown', altKey: true });
    const update = setGroups.mock.calls[0]![0] as (cur: SidebarGroup[]) => SidebarGroup[];
    expect(update(groups)).toEqual([{ id: 'eng', name: 'Inżynieria', items: ['a3', 'a1'] }]);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Pisarka' }), { key: 'F10', shiftKey: true });
    expect(screen.getByRole('menuitem', { name: /Bez grupy/ })).toBeTruthy();
  });

  it('creates a group and lets an admin publish the groups as the default', () => {
    groups = [{ id: 'eng', name: 'Inżynieria', items: ['a1'] }];
    render(<AgentGroups agents={team} query="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Opcje grup' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Nowa grupa' }));
    const update = setGroups.mock.calls[0]![0] as (cur: SidebarGroup[]) => SidebarGroup[];
    expect(update(groups).map((g) => g.name)).toEqual(['Inżynieria', 'Nowa grupa']);
    fireEvent.click(screen.getByRole('button', { name: 'Opcje grup' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Ustaw moje grupy jako domyślne/ }));
    expect(publishDefault).toHaveBeenCalledWith(groups);
  });

  it('a group heading: F2 renames, the menu deletes', () => {
    groups = [{ id: 'eng', name: 'Inżynieria', items: ['a1'] }];
    render(<AgentGroups agents={team} query="" />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Inżynieria, 1 agent' }), { key: 'F2' });
    const input = screen.getByRole('textbox', { name: 'Nazwa grupy' });
    fireEvent.change(input, { target: { value: 'Kod' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const rename = setGroups.mock.calls[0]![0] as (cur: SidebarGroup[]) => SidebarGroup[];
    expect(rename(groups)[0]!.name).toBe('Kod');
    fireEvent.click(screen.getByRole('button', { name: 'Opcje: Inżynieria' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Usuń grupę/ }));
    const remove = setGroups.mock.calls[1]![0] as (cur: SidebarGroup[]) => SidebarGroup[];
    expect(remove(groups)).toEqual([]);
  });

  it('a search hides the groups without a match', () => {
    groups = [{ id: 'eng', name: 'Inżynieria', items: ['a3'] }];
    const blocks = agentBlocks(team, groups, { isCollapsed: () => false, query: 'kod' });
    expect(blocks.map((b) => b.id)).toEqual([REST_GROUP]);
    render(<AgentGroups agents={team} query="zzz" noMatch={<p>nic</p>} />);
    expect(screen.getByText('nic')).toBeTruthy();
  });
});
