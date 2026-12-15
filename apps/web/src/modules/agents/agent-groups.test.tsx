import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { SidebarGroup } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';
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

import { AgentGroups, agentBlocks, WORKING_GROUP } from './AgentGroups';

const agent = (id: string, name: string, status: AgentDetails['status'] = 'idle'): AgentDetails =>
  ({ id, name, status, role: '', description: '', traits: [], skills: [], model: 'sonnet', permissions: 'ask_first', source: 'local', lastRunAt: null }) as unknown as AgentDetails;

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
  const team = [agent('a1', 'Pisarka'), agent('a2', 'Kodzik', 'working'), agent('a3', 'Tester'), agent('a4', 'Planista')];

  it('puts working agents in "Pracują teraz" on top, the rest in their groups, the ungrouped last', () => {
    groups = [{ id: 'eng', name: 'Inżynieria', items: ['a2', 'a3'] }];
    render(<AgentGroups agents={team} pending={new Map()} query="" />);
    expect(headings()).toEqual(['Pracują teraz, 1 w pracy', 'Inżynieria, 1 agent', 'Pozostałe agenty, 2 agenty']);
    expect(cardsIn('Pracują teraz')).toEqual(['Kodzik']);
    expect(cardsIn('Inżynieria')).toEqual(['Tester']);
    expect(cardsIn('Pozostałe agenty')).toEqual(['Pisarka', 'Planista']);
  });

  it('without groups the ungrouped agents are "Wszystkie agenty"', () => {
    render(<AgentGroups agents={[agent('a1', 'Pisarka')]} pending={new Map()} query="" />);
    expect(headings()).toEqual(['Wszystkie agenty, 1 agent']);
  });

  it('agents waiting for you count as working now; collapsed, the group still counts them', () => {
    groups = [{ id: 'prod', name: 'Produkt', items: ['a1', 'a2', 'a3'] }];
    collapsed = [WORKING_GROUP];
    render(<AgentGroups agents={[agent('a1', 'Pisarka', 'blocked'), agent('a2', 'Tester'), agent('a3', 'Planista')]} pending={new Map([['a2', 1]])} query="" />);
    const toggle = screen.getByRole('button', { name: 'Pracują teraz, 2 w pracy, 2 agenty czekają na Ciebie' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Tester')).toBeNull();
    expect(screen.getByRole('button', { name: 'Produkt, 1 agent' })).toBeTruthy();
    fireEvent.click(toggle);
    expect(setCollapsed).toHaveBeenCalledWith(WORKING_GROUP, false);
  });

  it('"Przenieś do grupy" in the card menu moves the agent', () => {
    groups = [{ id: 'eng', name: 'Inżynieria', items: [] }];
    render(<AgentGroups agents={[agent('a1', 'Pisarka')]} pending={new Map()} query="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Opcje: Pisarka' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Inżynieria/ }));
    expect(setGroups).toHaveBeenCalledWith([{ id: 'eng', name: 'Inżynieria', items: ['a1'] }]);
  });

  it('Alt+arrow moves a card inside its group; Shift+F10 opens its menu', () => {
    groups = [{ id: 'eng', name: 'Inżynieria', items: ['a1', 'a3'] }];
    render(<AgentGroups agents={team} pending={new Map()} query="" />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Pisarka' }), { key: 'ArrowDown', altKey: true });
    const update = setGroups.mock.calls[0]![0] as (cur: SidebarGroup[]) => SidebarGroup[];
    expect(update(groups)).toEqual([{ id: 'eng', name: 'Inżynieria', items: ['a3', 'a1'] }]);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Pisarka' }), { key: 'F10', shiftKey: true });
    expect(screen.getByRole('menuitem', { name: /Bez grupy/ })).toBeTruthy();
  });

  it('creates a group and lets an admin publish the groups as the default', () => {
    groups = [{ id: 'eng', name: 'Inżynieria', items: ['a1'] }];
    render(<AgentGroups agents={team} pending={new Map()} query="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Nowa grupa' }));
    const update = setGroups.mock.calls[0]![0] as (cur: SidebarGroup[]) => SidebarGroup[];
    expect(update(groups).map((g) => g.name)).toEqual(['Inżynieria', 'Nowa grupa']);
    fireEvent.click(screen.getByRole('button', { name: 'Opcje grup' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Ustaw moje grupy jako domyślne/ }));
    expect(publishDefault).toHaveBeenCalledWith(groups);
  });

  it('a group heading: F2 renames, the menu deletes', () => {
    groups = [{ id: 'eng', name: 'Inżynieria', items: ['a1'] }];
    render(<AgentGroups agents={team} pending={new Map()} query="" />);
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
    const blocks = agentBlocks(team, groups, { pending: new Map(), isCollapsed: () => false, query: 'kod' });
    expect(blocks.map((b) => b.id)).toEqual([WORKING_GROUP]);
    render(<AgentGroups agents={team} pending={new Map()} query="zzz" noMatch={<p>nic</p>} />);
    expect(screen.getByText('nic')).toBeTruthy();
  });
});

describe('agent card skills count', () => {
  const withSkills = (id: string, name: string, n: number) => ({ ...agent(id, name), skills: Array.from({ length: n }, (_, i) => `s${i}`) }) as unknown as AgentDetails;
  const team = [withSkills('a1', 'Jeden', 1), withSkills('a2', 'Trzy', 3), withSkills('a3', 'Pięć', 5), withSkills('a4', 'Zero', 0)];

  it('uses the plural forms of the active language', () => {
    render(<AgentGroups agents={team} pending={new Map()} query="" />);
    expect(screen.getByText('1 skill')).toBeTruthy();
    expect(screen.getByText('3 skille')).toBeTruthy();
    expect(screen.getByText('5 skilli')).toBeTruthy();
    expect(screen.queryByText(/skill\(i\)/)).toBeNull();
    cleanup();

    setLocalePreference('en');
    try {
      render(<AgentGroups agents={team} pending={new Map()} query="" />);
      expect(screen.getByText('1 skill')).toBeTruthy();
      expect(screen.getByText('3 skills')).toBeTruthy();
      expect(screen.getByText('5 skills')).toBeTruthy();
      expect(screen.queryByText(/^0 skill/)).toBeNull();
    } finally {
      setLocalePreference('pl');
    }
  });
});
