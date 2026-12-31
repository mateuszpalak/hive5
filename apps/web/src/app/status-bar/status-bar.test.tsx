import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { API_CONTRACT_REVISION, SERVER_CAPABILITIES, type DashboardData, type DeviceLoad, type ProviderLimits } from '@hive/contracts';
import { agentsSummary, announcements, barLimits, batteryTone, connectionState, formatGb, loadTone, machinesSummary, memoryPercent, syncingRepos, worthShowing } from './format';
import { availableItems, readStatusBar, resolveStatusBar, withItem, withVisible } from './settings';

const NOW = Date.parse('2026-11-27T10:00:00Z');
const limits = (five: number | null, week: number | null): ProviderLimits => ({
  provider: 'claude',
  fetchedAt: '2026-11-27T09:59:00Z',
  stale: false,
  windows: [
    { id: 'seven_day_opus', label: 'Tydzień (Opus)', usedPercent: 10, resetsAt: null },
    { id: 'five_hour', label: 'Sesja 5 h', usedPercent: five, resetsAt: '2026-11-27T12:30:00Z' },
    { id: 'seven_day', label: 'Tydzień', usedPercent: week, resetsAt: '2026-12-01T09:00:00Z' },
  ],
});

describe('status bar settings', () => {
  it('everything is on by default and toggles are kept per item', () => {
    expect(resolveStatusBar(readStatusBar({}))).toEqual({ visible: true, items: { limits: true, host: true, machines: true, agents: true, connection: true } });
    const s = withItem(withVisible({}, true), 'host', false);
    expect(resolveStatusBar(s).items.host).toBe(false);
    expect(resolveStatusBar(withVisible(s, false)).visible).toBe(false);
    expect(readStatusBar({ statusBar: 'garbage' })).toEqual({});
  });

  it('computer load is offered only in the desktop app', () => {
    expect(availableItems(false).map((i) => i.id)).toEqual(['limits', 'agents', 'machines', 'connection']);
    expect(availableItems(true).map((i) => i.id)).toContain('host');
  });
});

const GB = 1024 ** 3;
const machine = (name: string, metrics: DeviceLoad['metrics'], reportsMetrics = true): DeviceLoad => ({
  deviceId: name,
  name,
  os: 'linux',
  reportsMetrics,
  metrics,
  measuredAt: metrics ? '2026-11-27T10:00:00Z' : null,
});

describe('machines load (PLQ-789)', () => {
  it('names the busiest machine and puts machines without a reading last', () => {
    const s = machinesSummary([
      machine('Laptop', { cpuPercent: 12, cpuCount: 8, memoryUsed: 4 * GB, memoryTotal: 16 * GB }),
      machine('VPS', { cpuPercent: 81.6, cpuCount: 2, memoryUsed: 1 * GB, memoryTotal: 4 * GB }),
      machine('Old box', null, false),
      machine('New box', null),
    ]);
    expect(s.online).toBe(4);
    expect(s.busiest).toMatchObject({ name: 'VPS', cpu: 82, ram: 25 });
    expect(s.lines.map((l) => l.text)).toEqual([
      'VPS: procesor 82%, pamięć 25% (1,0 GB z 4,0 GB)',
      'Laptop: procesor 12%, pamięć 25% (4,0 GB z 16,0 GB)',
      'Old box: obciążenie nieznane (zaktualizuj Hive5 Core na tej maszynie)',
      'New box: czekam na pierwszy odczyt',
    ]);
  });

  it('has no busiest machine when none reported a reading', () => {
    expect(machinesSummary([machine('Old box', null, false)])).toMatchObject({ online: 1, busiest: null });
    expect(machinesSummary([])).toMatchObject({ online: 0, busiest: null, lines: [] });
  });
});

describe('status bar formatting', () => {
  it('picks the 5-hour and weekly windows and uses the dashboard thresholds', () => {
    const bar = barLimits(limits(28, 85), NOW);
    expect(bar.map((l) => [l.short, l.used, l.level])).toEqual([
      ['5 h', 28, 'plenty'],
      ['Tydzień', 85, 'critical'],
    ]);
    expect(bar[0]!.description).toBe(
      'Sesja 5 h: wykorzystano 28%, wystarczy, odnowi się za 2 h 30 min (dziś ' +
        new Date('2026-11-27T12:30:00Z').toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }) +
        '). Odczyt z ' +
        new Date('2026-11-27T09:59:00Z').toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }),
    );
    expect(barLimits(limits(null, 60), NOW)[0]!.level).toBe('unknown');
    expect(barLimits(null)).toEqual([]);
    expect(barLimits(limits(90, 60), Date.parse('2026-11-27T13:00:00Z'))[0]!.used).toBe(0);
  });

  it('counts decisions without messages', () => {
    const data = {
      counters: { agents: { working: 2, blocked: 1, items: [] } },
      decisions: [{ kind: 'tool_approval' }, { kind: 'mention' }, { kind: 'workflow_gate' }, { kind: 'dm' }],
    } as unknown as DashboardData;
    expect(agentsSummary(data)).toEqual({ working: 2, blocked: 1, decisions: 2, autoDecided: 0 });
    expect(agentsSummary(undefined)).toBeNull();
  });

  it('computer load tones and units', () => {
    expect([loadTone(40), loadTone(80), loadTone(95)]).toEqual(['ok', 'high', 'critical']);
    expect(batteryTone({ percent: 8, plugged: false, charging: false })).toBe('critical');
    expect(batteryTone({ percent: 8, plugged: true, charging: true })).toBe('ok');
    expect(batteryTone({ percent: 18, plugged: false, charging: false })).toBe('high');
    expect(memoryPercent({ memoryUsed: 12 * 1024 ** 3, memoryTotal: 16 * 1024 ** 3 })).toBe(75);
    expect(formatGb(12.4 * 1024 ** 3)).toBe('12,4 GB');
  });

  it('the bar shows every warning, or only the fullest value when there is none (PLQ-981)', () => {
    const calm = { percent: 4, tone: 'ok' as const };
    const fuller = { percent: 31, tone: 'ok' as const };
    const low = { percent: 9, tone: 'critical' as const };
    expect(worthShowing([calm, fuller])).toEqual([fuller]);
    expect(worthShowing([calm, low, fuller])).toEqual([low]);
    expect(worthShowing([])).toEqual([]);
  });

  it('connection and code sync', () => {
    expect(connectionState('open')).toBe('online');
    expect(connectionState('open', false)).toBe('offline');
    expect(connectionState('connecting')).toBe('connecting');
    const a = syncingRepos(new Map(), { projectId: 'p1', projectName: 'Hive', status: 'syncing' });
    expect([...a.values()]).toEqual(['Hive']);
    expect(syncingRepos(a, { projectId: 'p1', projectName: 'Hive', status: 'ready' }).size).toBe(0);
  });

  it('announces only changes that matter', () => {
    const base = { connection: 'online' as const, limits: { five_hour: 'plenty' as const }, battery: 'ok' as const };
    expect(announcements(base, base)).toEqual([]);
    expect(announcements(base, { ...base, connection: 'offline' })).toEqual(['Utracono połączenie z serwerem Hive5']);
    expect(announcements({ ...base, connection: 'offline' }, base)).toEqual(['Połączenie z serwerem Hive5 przywrócone']);
    expect(announcements(base, { ...base, limits: { five_hour: 'critical' } }, { five_hour: 'Sesja 5 h' })).toEqual(['Sesja 5 h: wykorzystano ponad 80%']);
    expect(announcements({ connection: null, limits: {}, battery: null }, { ...base, limits: { five_hour: 'critical' } })).toEqual([]);
    expect(announcements(base, { ...base, battery: 'high' })).toEqual(['Niski poziom baterii']);
  });
});

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  updateSettings: vi.fn(async (_patch: Record<string, unknown>) => {}),
  push: vi.fn(),
  desktop: false,
  hostMetrics: vi.fn(),
  dashboard: null as unknown,
  project: null as { id: string; name: string } | null,
  fetchDashboard: vi.fn(),
  machines: [] as DeviceLoad[],
  machinesFail: false,
}));

vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ history: { push: h.push } }) }));
vi.mock('../session', () => ({ useSession: () => ({ user: { id: 'me' }, org: { id: 'org-1' }, settings: h.settings, updateSettings: h.updateSettings, project: h.project }) }));
vi.mock('@/lib/features', () => ({ useFeature: () => true }));
vi.mock('@/lib/hooks', () => ({ useWsStatus: () => 'open', useWsEvent: () => {} }));
vi.mock('@/lib/ws', () => ({ ws: { on: () => () => {} } }));
vi.mock('@/lib/api', () => ({
  api: {
    get: vi.fn(async (path: string) =>
      path === '/api/health' ? { ok: true, version: '1.4.0' } : path === '/api/runners/devices/load' ? (h.machinesFail ? Promise.reject(new Error('404')) : { machines: h.machines }) : h.dashboard,
    ),
  },
}));
vi.mock('@/platform', () => ({
  platform: {
    get hostMetricsAvailable() {
      return h.desktop;
    },
    get isNative() {
      return h.desktop;
    },
    hostMetrics: h.hostMetrics,
    localDevice: async () => (h.desktop ? { serverUrl: '', deviceId: 'MacBook', name: 'MacBook' } : null),
    appVersion: async () => (h.desktop ? '0.1.0' : null),
  },
}));

import { StatusBar } from './StatusBar';
import { StatusBarSettingsCard } from './StatusBarSettingsCard';
import { registerModuleContributions } from '@/lib/provides';

registerModuleContributions([{ id: 'dashboard', provides: { fetchDashboard: h.fetchDashboard } }]);

function renderWith(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

const dashboard = (): DashboardData =>
  ({
    decisions: [
      { kind: 'tool_approval', key: 'a' },
      { kind: 'mention', key: 'b' },
    ],
    counters: { agents: { working: 3, blocked: 1, items: [] }, devices: { online: 1, total: 2 } },
    activity: [],
    limits: limits(28, 85),
    teamLimits: null,
    unavailable: [],
    generatedAt: '2026-11-27T10:00:00Z',
  }) as unknown as DashboardData;

function onBar(item: HTMLElement): string {
  const shown = item.cloneNode(true) as HTMLElement;
  shown.querySelector('[role="tooltip"]')?.remove();
  return shown.textContent ?? '';
}

describe('<StatusBar>', () => {
  beforeEach(() => {
    h.settings = {};
    h.desktop = false;
    h.dashboard = dashboard();
    h.project = null;
    h.fetchDashboard.mockReset().mockImplementation(async () => h.dashboard as DashboardData);
    h.updateSettings.mockClear();
    h.push.mockClear();
    h.hostMetrics.mockReset();
    h.machines = [];
  });

  it('machines: shows the online machines and the busiest one, hidden when none is online (PLQ-789)', async () => {
    h.machines = [
      machine('VPS', { cpuPercent: 91, cpuCount: 2, memoryUsed: 1 * GB, memoryTotal: 4 * GB }),
      machine('Laptop', { cpuPercent: 5, cpuCount: 8, memoryUsed: 2 * GB, memoryTotal: 16 * GB }),
    ];
    renderWith(<StatusBar />);
    const item = await screen.findByRole('link', { name: /^Obciążenie maszyn\. 2 maszyny online\. VPS: procesor 91%/ });
    expect(item.getAttribute('href')).toBe('/settings?tab=devices');
    expect(onBar(item)).toBe('VPSProcesor91%');
    cleanup();
    h.machines = [];
    renderWith(<StatusBar />);
    await screen.findByRole('link', { name: /Połączenie\./ });
    expect(screen.getByRole('contentinfo').querySelector('[data-status-item="machines"]')).toBeNull();
  });
  it('machines: an online machine without readings still shows, with load unknown (PLQ-791)', async () => {
    h.machines = [machine('minipc', null, false)];
    renderWith(<StatusBar />);
    const item = await screen.findByRole('link', { name: /^Obciążenie maszyn\. 1 maszyna online\. minipc: obciążenie nieznane \(zaktualizuj Hive5 Core/ });
    expect(onBar(item)).toBe('1 maszyna');
    expect(within(item).getByTestId('load-card').textContent).toContain('minipc: obciążenie nieznane');
  });

  it('machines: says the load is unavailable when the server does not answer (PLQ-791)', async () => {
    h.machinesFail = true;
    onTestFinished(() => void (h.machinesFail = false));
    renderWith(<StatusBar />);
    const item = await screen.findByRole('link', { name: /^Obciążenie maszyn niedostępne/ });
    expect(item.textContent).toContain('obciążenie maszyn niedostępne');
  });
  afterEach(cleanup);

  it('shows limits, agents, decisions and connection in the browser (no computer load)', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW);
    onTestFinished(() => clock.mockRestore());
    renderWith(<StatusBar />);
    const bar = screen.getByRole('contentinfo', { name: 'Pasek stanu' });
    const limitsLink = await within(bar).findByRole('link', { name: /^Limity Claude\. Sesja 5 h: wykorzystano 28%/ });
    expect(limitsLink.getAttribute('href')).toBe('/settings?tab=ai-accounts');
    expect(limitsLink.querySelector('[data-limit-level="critical"]')?.textContent).toContain('85%');
    const card = within(limitsLink).getByTestId('limits-card');
    expect(within(card).getByTestId('limit-row-five_hour').textContent).toMatch(/^Sesja 5 h28%odnowi się za 2 h 30 mindziś /);
    expect(within(card).getByTestId('limit-row-seven_day').textContent).toMatch(/^TydzieńPrawie wyczerpany85%/);
    expect(card.textContent?.match(/Odczyt z/g)).toHaveLength(1);
    expect(bar.querySelector('[data-status-item="agents"]')).toBeNull();
    const decisions = within(bar).getByRole('link', { name: '1 decyzja czeka na Ciebie' });
    expect(decisions.getAttribute('href')).toBe('/dashboard?tab=needs');
    expect(decisions.textContent).toMatch(/^1 decyzja czeka na Ciebie/);
    expect(within(decisions).getByRole('tooltip').textContent).toContain('3 agenty pracują, 1 agent czeka na człowieka');
    const connection = await within(bar).findByRole('link', { name: /Połączenie\. Serwer: połączono, odpowiedź w \d+ ms.*Wersja serwera: 1\.4\.0/ });
    expect(connection.textContent).toMatch(/^PołączonoSerwer do aktualizacjiSerwer: /);
    expect(within(connection).getByRole('tooltip').textContent).toContain('Urządzenia');
    expect(bar.querySelector('[data-status-item="host"]')).toBeNull();
    expect(h.hostMetrics).not.toHaveBeenCalled();

    fireEvent.click(limitsLink);
    expect(h.push).toHaveBeenCalledWith('/settings?tab=ai-accounts');
  });

  it('in the menu: the limits and the load as rows, no agents, and the connection only while something is wrong (D236)', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW);
    onTestFinished(() => clock.mockRestore());
    const { serverContract } = await import('@/lib/server-contract');
    onTestFinished(() => serverContract.reset());
    renderWith(<StatusBar variant="menu" />);
    const menu = screen.getByRole('group', { name: 'Pasek stanu' });
    const limitsLink = await within(menu).findByRole('link', { name: /^Limity Claude\./ });
    expect(limitsLink.querySelector('[data-limit-level="critical"]')?.textContent).toBe('Claude, Tydzień85%');
    expect(menu.querySelector('[data-status-item="decisions"]')).toBeNull();
    expect(await within(menu).findByTestId('contract-mismatch')).toBeTruthy();
    act(() => serverContract.announce({ contractRevision: API_CONTRACT_REVISION, capabilities: [...SERVER_CAPABILITIES] }));
    expect(menu.querySelector('[data-status-item="connection"]')).toBeNull();
  });

  it('claims nothing waits for me when only an agent waits for somebody else (PLQ-905)', async () => {
    h.dashboard = { ...dashboard(), decisions: [{ kind: 'dm', key: 'b' }] };
    renderWith(<StatusBar />);
    const bar = screen.getByRole('contentinfo', { name: 'Pasek stanu' });
    await within(bar).findByRole('link', { name: /^Agenty: .*1 agent czeka na człowieka/ });
    expect(bar.querySelector('[data-status-item="decisions"]')).toBeNull();
  });

  it('counts in the project of the top bar, as Home does, and says so (PLQ-905)', async () => {
    h.project = { id: 'p1', name: 'Płatności' };
    renderWith(<StatusBar />);
    const decisions = await screen.findByRole('link', { name: '1 decyzja czeka na Ciebie' });
    expect(h.fetchDashboard).toHaveBeenCalledWith('p1');
    expect(within(decisions).getByRole('tooltip').textContent).toContain('w projekcie Płatności');
  });

  it('says what the automatic decisions are (PLQ-905)', async () => {
    const data = dashboard();
    h.dashboard = { ...data, counters: { ...data.counters, autoDecided: { today: 2, since: '2026-11-27T00:00:00Z' } } };
    renderWith(<StatusBar />);
    const item = await screen.findByRole('link', { name: '1 decyzja czeka na Ciebie' });
    expect(within(item).getByRole('tooltip').textContent).toContain('Hive5 zdecydował dziś za Ciebie 2 razy');
  });

  it('connection item: a warning when the server is older, and nothing about the contract when it fits (PLQ-421, PLQ-983)', async () => {
    const { serverContract } = await import('@/lib/server-contract');
    renderWith(<StatusBar />);
    const bar = screen.getByRole('contentinfo', { name: 'Pasek stanu' });
    expect(await within(bar).findByTestId('contract-mismatch')).toBeTruthy();
    const conn = within(bar).getByRole('link', { name: /Połączenie\./ });
    expect(conn.getAttribute('aria-label')).toContain('Serwer wymaga aktualizacji (wersja 0, potrzebna 1)');
    act(() => serverContract.announce({ contractRevision: API_CONTRACT_REVISION, capabilities: [...SERVER_CAPABILITIES] }));
    expect(within(bar).queryByTestId('contract-mismatch')).toBeNull();
    expect(conn.textContent).not.toMatch(/Kontrakt|wymaga aktualizacji/);
    serverContract.reset();
  });

  it('desktop: shows CPU, RAM and battery from the platform bridge', async () => {
    h.desktop = true;
    h.hostMetrics.mockResolvedValue({ cpuPercent: 23.4, cpuCount: 10, memoryUsed: 12 * 1024 ** 3, memoryTotal: 16 * 1024 ** 3, battery: { percent: 15, plugged: false, charging: false } });
    renderWith(<StatusBar />);
    const host = await screen.findByRole('link', { name: /^Obciążenie komputera\. Procesor: 23% \(10 rdzeni\)\. Pamięć: 12,0 GB z 16,0 GB \(75%\)\. Bateria 15%, praca na baterii/ });
    expect(onBar(host)).toBe('Ten komputerPamięć75%Bateria15%');
  });

  it('desktop: one load item for this computer and the other machines, with a card on hover (PLQ-806)', async () => {
    h.desktop = true;
    h.hostMetrics.mockResolvedValue({ cpuPercent: 11, cpuCount: 10, memoryUsed: 8 * GB, memoryTotal: 16 * GB, battery: { percent: 100, plugged: true, charging: false } });
    h.machines = [
      machine('MacBook', { cpuPercent: 23, cpuCount: 10, memoryUsed: 8 * GB, memoryTotal: 16 * GB }),
      machine('VPS', { cpuPercent: 91, cpuCount: 2, memoryUsed: 1 * GB, memoryTotal: 4 * GB }),
    ];
    renderWith(<StatusBar />);
    const item = await screen.findByRole('link', { name: /^Obciążenie komputera\..*VPS: procesor 91%/ });
    expect(item.getAttribute('aria-label')).not.toContain('MacBook: procesor');
    expect(onBar(item)).toBe('Ten komputerPamięć50%VPS: duże obciążenie');
    const bar = screen.getByRole('contentinfo');
    expect(bar.querySelector('[data-status-item="machines"]')).toBeNull();
    const card = within(item).getByTestId('load-card');
    expect(card.textContent).toContain('MacBook');
    expect(card.textContent).toContain('ten komputer');
    expect(card.textContent).toContain('VPS');
  });

  it('desktop: a calm computer shows one value, and nothing says that no agent works (PLQ-981)', async () => {
    h.desktop = true;
    h.hostMetrics.mockResolvedValue({ cpuPercent: 12, cpuCount: 10, memoryUsed: 5 * GB, memoryTotal: 16 * GB, battery: { percent: 89, plugged: false, charging: false } });
    h.machines = [machine('VPS', { cpuPercent: 3, cpuCount: 2, memoryUsed: 1 * GB, memoryTotal: 4 * GB })];
    h.dashboard = { ...dashboard(), counters: { ...dashboard().counters, agents: { working: 0, blocked: 1 } }, decisions: [] };
    renderWith(<StatusBar />);
    const item = await screen.findByRole('link', { name: /^Obciążenie komputera\..*Bateria 89%.*VPS/ });
    expect(onBar(item)).toBe('Ten komputerPamięć31%');
    await screen.findByRole('link', { name: /^Limity Claude\. Sesja/ });
    expect(screen.getByRole('contentinfo').querySelector('[data-status-item="agents"]')).toBeNull();
  });

  it('hides switched-off items and the whole bar', async () => {
    h.settings = { statusBar: { items: { limits: false, agents: false } } };
    renderWith(<StatusBar />);
    await screen.findByRole('link', { name: /Wersja serwera: 1\.4\.0/ });
    expect(screen.queryByRole('link', { name: /^Limity Claude/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /^Agenty/ })).toBeNull();
    cleanup();
    h.settings = { statusBar: { hidden: true } };
    renderWith(<StatusBar />);
    expect(screen.queryByRole('contentinfo')).toBeNull();
  });

  it('right click opens a menu that toggles items', async () => {
    renderWith(<StatusBar />);
    const bar = screen.getByRole('contentinfo', { name: 'Pasek stanu' });
    fireEvent.contextMenu(bar, { clientX: 300, clientY: 700 });
    const menu = screen.getByRole('menu', { name: 'Pasek stanu' });
    const agents = within(menu).getByRole('menuitemcheckbox', { name: 'Agenty i przebiegi' });
    expect(agents.getAttribute('aria-checked')).toBe('true');
    expect(within(menu).queryByRole('menuitemcheckbox', { name: 'Obciążenie komputera' })).toBeNull();
    fireEvent.click(agents);
    expect(h.updateSettings).toHaveBeenCalledWith({ statusBar: { items: { agents: false } } });
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Ukryj pasek stanu' }));
    expect(h.updateSettings).toHaveBeenLastCalledWith({ statusBar: { hidden: true } });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });
});

describe('<StatusBarSettingsCard>', () => {
  afterEach(cleanup);

  it('switches the bar and each item', () => {
    h.settings = { statusBar: { items: { connection: false } } };
    h.desktop = true;
    renderWith(<StatusBarSettingsCard />);
    expect(screen.getByRole('switch', { name: 'Pokazuj pasek stanu' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: 'Połączenie i synchronizacja' }).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('switch', { name: 'Obciążenie komputera' }));
    expect(h.updateSettings).toHaveBeenLastCalledWith({ statusBar: { items: { connection: false, host: false } } });
    fireEvent.click(screen.getByRole('switch', { name: 'Pokazuj pasek stanu' }));
    expect(h.updateSettings).toHaveBeenLastCalledWith({ statusBar: { items: { connection: false }, hidden: true } });
  });

  it('browser: no computer-load switch, with a note why', () => {
    h.settings = {};
    h.desktop = false;
    renderWith(<StatusBarSettingsCard />);
    expect(screen.queryByRole('switch', { name: 'Obciążenie komputera' })).toBeNull();
    expect(screen.getByText(/pokazuje tylko aplikacja desktop Hive5/)).toBeTruthy();
  });
});
