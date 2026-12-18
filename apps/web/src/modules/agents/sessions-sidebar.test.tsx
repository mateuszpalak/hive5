import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { AgentRunDetails, Device } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const DEV_LOCAL = '11111111-1111-4111-8111-111111111111';
const DEV_VPS = '22222222-2222-4222-8222-222222222222';
const DEV_OFF = '33333333-3333-4333-8333-333333333333';

let runs: AgentRunDetails[] = [];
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
  useRunnerDevices: () => ({ data: devices, isLoading: false }),
  useAgents: () => ({ data: [{ id: 'a1', name: 'Kodzik', avatar: null, slug: 'kodzik' }] }),
}));
vi.mock('@/shell', async () => {
  const parts = await import('@/app/sidebar-parts');
  return {
    ...(await vi.importActual<object>('@/lib/i18n')),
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
const { runWorktree, sessionGroups, worktreeText } = await import('./sessions');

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
  it('this computer first, then my online devices and any device with my run; then the server and the waiting runs', () => {
    const groups = sessionGroups(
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
      ['server', ['r2']],
      ['waiting', ['r3']],
    ]);
    expect(groups[0]!.local).toBe(true);
  });

  it('keeps a run on a device I no longer see', () => {
    const groups = sessionGroups([run('r1', { runner: `device:${DEV_VPS}` })], [], { userId: 'me', localDeviceId: null });
    expect(groups).toMatchObject([{ id: DEV_VPS, device: null, runs: [{ id: 'r1' }] }]);
  });
});

describe('D80: the Agents sidebar section', () => {
  it('lists the runs and other sessions of each device with their worktree', () => {
    setLocalePreference('en');
    devices = [device(DEV_LOCAL, 'MacBook', true), device(DEV_VPS, 'VPS', true), device(DEV_OFF, 'Old laptop', false)];
    runs = [
      run('r1', { cwd: `device:${DEV_LOCAL}:/Users/ala/shop-web`, branch: 'feat/cart' }),
      run('r2', { status: 'blocked', cwd: `device:${DEV_LOCAL}:/Users/ala/api`, branch: 'main' }),
      run('r3', { runner: `device:${DEV_OFF}`, status: 'queued', repoName: 'docs' }),
    ];
    path = '/agents/runs/r2';
    render(<AgentSessionsSection />);
    expect(screen.getByText('Working now')).toBeTruthy();

    const local = within(screen.getByTestId(`sessions-group-${DEV_LOCAL}`));
    expect(local.getByRole('button', { name: /MacBook \(this computer\).*2 agents/ }).getAttribute('aria-expanded')).toBe('true');
    const rows = local.getAllByRole('link');
    expect(rows.map((r) => r.textContent)).toEqual(['workingKodzikshop-web · feat/cart', 'blockedKodzikWaiting for a decision · api · main']);
    expect(rows[1]!.getAttribute('aria-current')).toBe('page');
    expect(rows[0]!.getAttribute('title')).toContain('/Users/ala/shop-web');
    expect(local.getAllByTestId('dot').map((d) => d.textContent)).toEqual(['working', 'blocked']);

    const vps = within(screen.getByTestId(`sessions-group-${DEV_VPS}`));
    expect(vps.getByRole('link').textContent).toBe('claude');

    const off = within(screen.getByTestId(`sessions-group-${DEV_OFF}`));
    expect(off.getByRole('button').textContent).toContain('offline');
    expect(off.getByRole('link').textContent).toBe('idleKodzikQueued · docs');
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
    expect(screen.getByText('Żaden agent nie pracuje na Twoich urządzeniach.')).toBeTruthy();
  });

  it('opens the device settings to add a machine', () => {
    setLocalePreference('en');
    render(<AgentSessionsSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Add machine' }));
    expect(navigate).toHaveBeenCalledWith({ to: '/settings', search: { tab: 'devices' } });
  });
});
