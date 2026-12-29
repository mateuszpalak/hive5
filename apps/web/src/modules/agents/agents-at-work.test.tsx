import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { AgentWorkItem } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';
import type { AgentApproval, AgentDetails } from './types';

let agents: AgentDetails[] = [];
let work: AgentWorkItem[] | undefined = [];
let approvals: AgentApproval[] = [];
let workFailed = false;
const refetch = vi.fn();

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  PageMenu: (await import('@/app/shell/PageBar')).PageMenu,
  ...(await import('@/app/SidebarTree')),
  ...(await import('@/app/sidebar-groups')),
  useSession: () => ({ user: { id: 'me', name: 'Ala' }, org: { id: 'o1' }, hasRole: () => false }),
  useSidebarGroups: () => ({ layout: { groups: [] }, groups: [], isCollapsed: () => false, setCollapsed: vi.fn(), setGroups: vi.fn(), canPublish: false }),
  usePinnedAgents: () => ({ pinned: [], isPinned: () => false, setPinned: vi.fn() }),
  pinAgentMenuItem: () => ({ label: 'Pin', onSelect: vi.fn() }),
}));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children, to, params, ...rest }: { children: ReactNode; to: string; params?: Record<string, string> }) => (
    <a href={to.replace('$runId', params?.['runId'] ?? '')} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('./api', () => ({
  useAgents: () => ({ data: agents, isLoading: false, error: null, refetch: vi.fn(), isRefetching: false }),
  useAgentWork: () => ({ data: work, isLoading: false, isError: workFailed, isRefetching: false, refetch }),
  useApprovals: () => ({ data: approvals }),
}));
vi.mock('./ApprovalCard', () => ({ ApprovalCard: ({ approval }: { approval: AgentApproval }) => <p>decide: {approval.title}</p> }));
vi.mock('./team-templates', () => ({ openNewAgent: vi.fn() }));
vi.mock('./tabs', () => ({ AgentsTabs: () => null }));

const { AgentsPage } = await import('./AgentsPage');
const { atWorkGroups, waitingAgentCount, workChip } = await import('./at-work');

const agent = (id: string, name: string, patch: Partial<AgentDetails> = {}): AgentDetails =>
  ({ id, name, status: 'idle', role: `Role of ${name}`, description: '', traits: [], avatar: null, ...patch }) as unknown as AgentDetails;

let n = 0;
const item = (agentId: string, patch: Partial<AgentWorkItem> = {}): AgentWorkItem => ({
  runId: `run-${n++}`,
  agentId,
  state: 'working',
  reason: null,
  source: 'task',
  title: 'Fix the cart',
  waitsForMe: false,
  startedAt: new Date(Date.now() - 12 * 60_000 - 5_000).toISOString(),
  finishedAt: null,
  resumeAt: null,
  payer: { userId: 'bob', name: 'Bob', rule: 'caller' },
  ...patch,
});

const headings = () => screen.getAllByRole('heading', { level: 2 }).map((h) => within(h).queryByRole('button')?.getAttribute('aria-label') ?? h.textContent);
const rowsIn = (group: string) =>
  within(screen.getByRole('region', { name: group }))
    .getAllByRole('link')
    .map((a) => a.textContent);

beforeEach(() => {
  setLocalePreference('en');
  agents = [agent('a1', 'Writer'), agent('a2', 'Coder'), agent('a3', 'Tester'), agent('a4', 'Planner')];
  work = [];
  approvals = [];
  workFailed = false;
});
afterEach(() => {
  cleanup();
  setLocalePreference('pl');
});

describe('Agents page: work first, then the catalog (PLQ-916)', () => {
  it('orders waiting, working, stuck and then the idle agents, each agent in one place', () => {
    work = [item('a2'), item('a3', { state: 'stuck', reason: 'limit' }), item('a1', { state: 'waiting', reason: 'approval' })];
    render(<AgentsPage />);
    expect(headings()).toEqual(['Waiting for a person1 task', 'Working1 task', 'Stuck1 task', 'Other agents, 1 agent']);
    expect(rowsIn('Waiting for a person')).toEqual(['Writer']);
    expect(rowsIn('Working')).toEqual(['Coder']);
    expect(rowsIn('Stuck')).toEqual(['Tester']);
    expect(
      within(screen.getByRole('region', { name: 'Other agents' }))
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(['Planner']);
  });

  it('a row says the task, how long it has run, who pays and the state in a word', () => {
    work = [item('a2', { runId: 'r9' }), item('a2', { title: 'Mine', payer: { userId: 'me', name: 'Ala', rule: 'caller' } })];
    render(<AgentsPage />);
    const [row] = screen.getAllByRole('listitem').filter((li) => li.textContent?.includes('Fix the cart'));
    expect(row!.textContent).toBe('CoderWorkingFix the cartFor 12 min · Bob pays');
    expect(within(row!).getByRole('link').getAttribute('href')).toBe('/agents/runs/r9');
    expect(screen.getByText('For 12 min · You pay')).toBeTruthy();
  });

  it('a failure says after how long it stopped', () => {
    const startedAt = '2026-12-28T10:00:00.000Z';
    work = [
      item('a2', { state: 'stuck', reason: 'failed', startedAt, finishedAt: '2026-12-28T10:08:30.000Z' }),
      item('a3', { state: 'stuck', reason: 'no_device', startedAt, finishedAt: '2026-12-28T10:00:01.000Z' }),
    ];
    render(<AgentsPage />);
    expect(screen.getByText('Failed after 8 min · Bob pays')).toBeTruthy();
    expect(screen.getByText('Failed right away · Bob pays')).toBeTruthy();
    expect(screen.getByText('Failed').getAttribute('data-tone')).toBe('danger');
  });

  it('with nothing running it is only the catalog, without a heading', () => {
    render(<AgentsPage />);
    expect(headings()).toEqual(['All agents']);
    expect(screen.queryByRole('region', { name: 'Working' })).toBeNull();
  });

  it('work of other people without a readable task names only its kind', () => {
    work = [item('a2', { title: null, source: 'workflow' })];
    render(<AgentsPage />);
    expect(screen.getByText('A workflow step')).toBeTruthy();
  });

  it('an agent busy with work the viewer may not see stays in the catalog without a state (D11)', () => {
    agents = [agent('a1', 'Writer', { status: 'working' }), agent('a2', 'Coder', { status: 'blocked' })];
    render(<AgentsPage />);
    expect(headings()).toEqual(['All agents']);
    expect(document.body.textContent).not.toMatch(/Working|Waiting|Stuck/);
    expect(document.querySelector('[aria-label="Working"], [title="Working"]')).toBeNull();
  });

  it('my decision comes first and can be made in place', () => {
    const mine = item('a3', { state: 'waiting', reason: 'approval', waitsForMe: true, startedAt: new Date().toISOString() });
    work = [item('a1', { state: 'waiting', reason: 'plan' }), mine];
    approvals = [{ id: 'ap', runId: mine.runId, agentId: 'a3', title: 'git push' } as unknown as AgentApproval];
    render(<AgentsPage />);
    expect(rowsIn('Waiting for a person')).toEqual(['Tester', 'Writer']);
    expect(screen.getByText('Waiting for you').getAttribute('data-tone')).toBe('waiting');
    expect(screen.getByText('decide: git push')).toBeTruthy();
  });

  it('a long group shows the first six and opens on demand', () => {
    work = Array.from({ length: 9 }, () => item('a2'));
    render(<AgentsPage />);
    expect(rowsIn('Working')).toHaveLength(6);
    fireEvent.click(screen.getByRole('button', { name: 'Show 3 more' }));
    expect(rowsIn('Working')).toHaveLength(9);
  });

  it('search looks at agents and tasks', () => {
    work = [item('a2'), item('a3', { title: 'Write the invoice' })];
    render(<AgentsPage />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'invoice' } });
    expect(rowsIn('Working')).toEqual(['Tester']);
    expect(screen.queryByText('No matching agents', { exact: false })).toBeNull();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(screen.getByText('No matching agents', { exact: false })).toBeTruthy();
  });

  it('says when the work could not be read, and still lets me decide', () => {
    work = undefined;
    workFailed = true;
    approvals = [{ id: 'ap', runId: 'r1', agentId: 'a3', title: 'git push' } as unknown as AgentApproval];
    render(<AgentsPage />);
    expect(screen.getByText('decide: git push')).toBeTruthy();
    expect(screen.getByText('Couldn’t load who is working now', { exact: false })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalled();
  });
});

describe('the state chip', () => {
  it('amber is only for waiting for a person (D113)', () => {
    const tones = (['approval', 'queued', 'no_device', 'limit', 'restart', 'flow_budget', 'no_account', 'failed', null] as const).flatMap((reason) =>
      (['working', 'stuck'] as const).map((state) => workChip({ state, reason, waitsForMe: false }).tone),
    );
    expect(tones).not.toContain('waiting');
    expect(workChip({ state: 'waiting', reason: null, waitsForMe: false })).toEqual({ tone: 'waiting', label: 'Waiting for a person' });
  });

  it('counts waiting agents once and leaves out work of agents that are gone', () => {
    const list = [item('a1', { state: 'waiting' }), item('a1', { state: 'waiting' }), item('a2', { state: 'stuck' })];
    expect(waitingAgentCount(list)).toBe(1);
    expect(atWorkGroups([item('gone')], agents)).toEqual([]);
  });
});
