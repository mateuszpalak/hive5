import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { AgentRunDetails, AgentWorkItem, Device } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const DEV_LOCAL = '11111111-1111-4111-8111-111111111111';
const DEV_VPS = '22222222-2222-4222-8222-222222222222';
const DEV_OFF = '33333333-3333-4333-8333-333333333333';

let runs: AgentRunDetails[] = [];
let recent: AgentRunDetails[] = [];
let work: AgentWorkItem[] = [];
let devices: Device[] = [];
let localDevice: string | null = DEV_LOCAL;
let path = '/agents';
const folded = new Set<string>();

vi.mock('./components', () => ({ AgentAvatar: ({ agent }: { agent: { status: string } }) => <span data-testid="dot">{agent.status}</span> }));
const navigate = vi.fn();
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) => select({ location: { pathname: path } }),
}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: localDevice }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('./api', () => ({
  useActiveRuns: () => ({ data: runs, isLoading: false }),
  useMyRecentRuns: () => ({ data: recent }),
  useAgentWork: () => ({ data: work }),
  useRunnerDevices: () => ({ data: devices, isLoading: false }),
  useAgents: () => ({ data: [{ id: 'a1', name: 'Kodzik', avatar: null, slug: 'kodzik' }] }),
}));
vi.mock('@/shell', async () => {
  const parts = await import('@/app/sidebar-parts');
  return {
    ...(await vi.importActual<object>('@/lib/i18n')),
    collapseList: parts.collapseList,
    SidebarHeading: parts.SidebarHeading,
    SidebarAddButton: parts.SidebarAddButton,
    SidebarDetailLink: ({ to, icon, label, detail, title, active }: { to: string; icon?: ReactNode; label: string; detail?: string; title?: string; active: boolean }) => (
      <a href={to} title={title} aria-current={active ? 'page' : undefined}>
        <span aria-hidden>{icon}</span>
        <span>{label}</span>
        {detail && <small>{detail}</small>}
      </a>
    ),
    ModuleSlot: ({ props }: { props: { deviceId: string } }) => (props.deviceId === DEV_VPS ? <a href={`/orca/${props.deviceId}/s1`}>claude</a> : null),
    platform: { kind: 'desktop', localDevice: async () => null },
    useSession: () => ({ user: { id: 'me' } }),
    useWsEvent: () => undefined,
    useSidebarExpandedSet: () => [(id: string) => folded.has(id), (id: string) => (folded.has(id) ? folded.delete(id) : folded.add(id))],
  };
});

const { AgentSessionsSection } = await import('./SessionsSidebar');
const { deviceGroups, finishedToday, runWorktree, worktreeText } = await import('./sessions');

const device = (id: string, name: string, online: boolean, ownerId = 'me'): Device => ({
  id,
  orgId: 'o',
  ownerId,
  name,
  os: 'macOS',
  online,
  sharedWith: [],
  createdAt: '',
  lastSeenAt: null,
  revokedAt: null,
});
const run = (id: string, patch: Partial<AgentRunDetails> = {}): AgentRunDetails =>
  ({
    id,
    agentId: 'a1',
    orgId: 'o',
    actingUserId: 'me',
    status: 'running',
    prompt: '',
    context: {},
    result: null,
    error: null,
    usage: null,
    startedAt: '',
    finishedAt: null,
    provider: 'claude',
    model: null,
    runner: `device:${DEV_LOCAL}`,
    cwd: null,
    eventCount: 0,
    ...patch,
  }) as AgentRunDetails;

afterEach(() => {
  cleanup();
  runs = [];
  recent = [];
  work = [];
  devices = [];
  localDevice = DEV_LOCAL;
  path = '/agents';
  folded.clear();
  setLocalePreference('pl');
});

describe('D80: the worktree of a run', () => {
  it('reads a device path, a server path, a temporary worktree and the repository before the snapshot', () => {
    expect(runWorktree({ cwd: `device:${DEV_LOCAL}:/Users/ala/shop-web`, branch: 'feat/cart', repoName: 'shop-web' })).toEqual({
      path: '/Users/ala/shop-web',
      folder: 'shop-web',
      temporary: false,
      repo: 'shop-web',
      branch: 'feat/cart',
    });
    const temp = runWorktree({ cwd: `device:${DEV_LOCAL}:/Users/ala/.hive5/worktrees/0f8b1c2d-1111-4222-8333-444455556666`, branch: null, repoName: 'shop-web' });
    expect(temp).toMatchObject({ temporary: true, folder: null });
    expect(worktreeText(temp, 'temporary worktree')).toBe('shop-web (temporary worktree)');
    expect(runWorktree({ cwd: 'local repository Shop (shop) on the device', branch: null, repoName: 'Shop' })).toMatchObject({ path: null, folder: null, repo: 'Shop' });
    expect(worktreeText(runWorktree({ cwd: 'C:\\work\\api', branch: 'main' }), 't')).toBe('api · main');
    expect(worktreeText(runWorktree({ cwd: '/srv/hive/workspaces/runs/r1', branch: 'hive/run-r1' }), 't')).toBe('r1 · hive/run-r1');
    expect(worktreeText(runWorktree({ cwd: null }), 't')).toBeNull();
  });
});

describe('D80: groups by device', () => {
  it('this computer first, then my online devices and any device with my run; a run on the server or without a device is in none', () => {
    const groups = deviceGroups(
      [run('r1', { runner: `device:${DEV_VPS}` }), run('r2', { runner: 'server' }), run('r3', { runner: 'my-device', status: 'waiting_for_runner' }), run('r4', { runner: `device:${DEV_OFF}` })],
      [
        device(DEV_OFF, 'Old laptop', false),
        device(DEV_VPS, 'VPS', true),
        device(DEV_LOCAL, 'MacBook', true),
        device('44444444-4444-4444-8444-444444444444', 'Shared', true, 'bob'),
        device('55555555-5555-4555-8555-555555555555', 'Idle', false),
      ],
      { userId: 'me', localDeviceId: DEV_LOCAL },
    );
    expect(groups.map((g) => [g.id, g.runs.map((r) => r.id)])).toEqual([
      [DEV_LOCAL, []],
      [DEV_VPS, ['r1']],
      [DEV_OFF, ['r4']],
    ]);
    expect(groups[0]!.local).toBe(true);
  });

  it('keeps a run on a device I no longer see', () => {
    const groups = deviceGroups([run('r1', { runner: `device:${DEV_VPS}` })], [], { userId: 'me', localDeviceId: null });
    expect(groups).toMatchObject([{ id: DEV_VPS, device: null, runs: [{ id: 'r1' }] }]);
  });
});

describe('D80: the Agents sidebar section', () => {
  const item = (runId: string, patch: Partial<AgentWorkItem> = {}): AgentWorkItem => ({
    runId,
    agentId: 'a1',
    state: 'working',
    reason: null,
    source: 'direct',
    title: null,
    waitsForMe: false,
    startedAt: '',
    finishedAt: null,
    resumeAt: null,
    payer: { userId: 'me', name: 'Ala', rule: 'caller' },
    ...patch,
  });
  const rowsOf = (state: string) =>
    within(screen.getByTestId(`sessions-${state}`))
      .getAllByRole('link')
      .map((r) => r.textContent);

  it('groups my runs by what they need, names the work first, and says where it is', () => {
    setLocalePreference('en');
    devices = [device(DEV_LOCAL, 'MacBook', true), device(DEV_VPS, 'VPS', true), device(DEV_OFF, 'Old laptop', false)];
    runs = [
      run('r1', { prompt: 'Fix the cart. Then stop.', cwd: `device:${DEV_LOCAL}:/Users/ala/shop-web`, branch: 'feat/cart' }),
      run('r2', { prompt: 'Push the fix', status: 'blocked', cwd: `device:${DEV_LOCAL}:/Users/ala/api`, branch: 'main' }),
      run('r3', { prompt: 'Write the docs', runner: `device:${DEV_VPS}`, status: 'queued', repoName: 'docs' }),
      run('r4', { prompt: 'Paused work', runner: `device:${DEV_OFF}`, status: 'blocked' }),
      run('r5', { prompt: 'No place', runner: 'my-device', status: 'waiting_for_runner' }),
    ];
    work = [item('r4', { state: 'stuck', reason: 'limit' }), item('r5', { state: 'stuck', reason: 'no_device' })];
    path = '/agents/runs/r2';
    render(<AgentSessionsSection />);

    expect(rowsOf('waiting')).toEqual(['blockedPush the fixKodzik · api · main']);
    expect(rowsOf('working')).toEqual(['workingFix the cartKodzik · shop-web · feat/cart', 'idleWrite the docsKodzik · Queued · VPS · docs']);
    expect(rowsOf('stuck')).toEqual(['idlePaused workKodzik · Stopped at the limit · Old laptop', 'idleNo placeKodzik · No device available']);
    expect(screen.queryByTestId('sessions-finished')).toBeNull();
    const current = screen.getByRole('link', { current: 'page' });
    expect(current.getAttribute('href')).toBe('/agents/runs/r2');
    expect(current.getAttribute('title')).toContain('/Users/ala/api');
  });

  it('lists what finished today, newest first, and opens the rest on demand', () => {
    setLocalePreference('en');
    const at = (minutes: number) => new Date(new Date().setHours(12, minutes, 0, 0)).toISOString();
    recent = Array.from({ length: 8 }, (_, i) => run(`f${i}`, { prompt: `Work ${i}`, status: i === 7 ? 'failed' : 'succeeded', finishedAt: at(i) }));
    render(<AgentSessionsSection />);
    expect(rowsOf('finished')).toHaveLength(5);
    expect(rowsOf('finished')[0]).toMatch(/Work 7Kodzik · Error · 12:07/);
    expect(rowsOf('finished')[1]).toMatch(/Work 6Kodzik · 12:06/);
    fireEvent.click(screen.getByRole('button', { name: 'Show 3 more' }));
    expect(rowsOf('finished')).toHaveLength(8);
  });

  it('counts only my own runs of today as finished today', () => {
    const now = new Date(2026, 11, 29, 15);
    const at = (day: number) => new Date(2026, 11, day, 10).toISOString();
    const found = finishedToday(
      [
        run('today', { status: 'succeeded', finishedAt: at(29) }),
        run('yesterday', { status: 'succeeded', finishedAt: at(28) }),
        run('running'),
        run('handed-off', { status: 'succeeded', finishedAt: at(29), executorUserId: 'bob' }),
      ],
      'me',
      now,
    );
    expect(found.map((r) => r.id)).toEqual(['today']);
  });

  it('keeps the devices with the sessions of other tools', () => {
    setLocalePreference('en');
    devices = [device(DEV_LOCAL, 'MacBook', true), device(DEV_VPS, 'VPS', true), device(DEV_OFF, 'Old laptop', false)];
    runs = [run('r1'), run('r2'), run('r3', { runner: `device:${DEV_OFF}` })];
    render(<AgentSessionsSection />);
    const local = within(screen.getByTestId(`sessions-group-${DEV_LOCAL}`));
    expect(local.getByRole('button', { name: /MacBook \(this computer\).*2 agents/ }).getAttribute('aria-expanded')).toBe('true');
    expect(local.getByText('Its agents are listed above')).toBeTruthy();
    expect(within(screen.getByTestId(`sessions-group-${DEV_VPS}`)).getByRole('link').textContent).toBe('claude');
    expect(within(screen.getByTestId(`sessions-group-${DEV_OFF}`)).getByRole('button').textContent).toContain('offline');
  });

  it('folds a device and says when an online device runs nothing', () => {
    devices = [device(DEV_LOCAL, 'MacBook', true)];
    render(<AgentSessionsSection />);
    const group = within(screen.getByTestId(`sessions-group-${DEV_LOCAL}`));
    expect(group.getByText('Nic nie działa')).toBeTruthy();
    fireEvent.click(group.getByRole('button'));
    expect(folded.has(DEV_LOCAL)).toBe(true);
  });

  it('says nothing works when I have no device and no run', () => {
    localDevice = null;
    render(<AgentSessionsSection />);
    expect(screen.getByText('Żaden agent teraz dla Ciebie nie pracuje.')).toBeTruthy();
  });

  it('opens the device settings to add a machine', () => {
    setLocalePreference('en');
    render(<AgentSessionsSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Add machine' }));
    expect(navigate).toHaveBeenCalledWith({ to: '/settings', search: { tab: 'devices' } });
  });
});
