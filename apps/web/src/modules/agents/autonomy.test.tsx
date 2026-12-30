import { autonomyUpdateResponseSchema, autonomyViewSchema } from '@hive/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AutoDecisionsResponse, AutonomyView } from '@hive/contracts';

const get = vi.fn();
const put = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a) },
  useSession: () => ({ user: { id: 'u1', name: 'Ala' }, org: { id: 'o1', name: 'Acme' }, hasRole: () => false }),
}));
vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: unknown }) => children }));

import { AutoDecisionsPage, AutonomyChip, AutonomyPicker } from './autonomy';

const view = (over: Partial<AutonomyView> = {}): AutonomyView => ({
  effective: { level: 'auto', reason: 'set', source: { scope: 'project', scopeId: 'p1', forEveryone: true, settingId: 's1', scopeName: 'Hive5' } },
  label: 'Auto · z projektu Hive5',
  settings: [],
  editable: { scope: 'agent', scopeId: 'a1', levels: ['ask', 'auto', 'full'], canSetForEveryone: false, personal: true },
  ...over,
});

let current = view();

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  current = view();
  get.mockImplementation(async (url: string) => {
    if (url === '/api/agents/autonomy') return current;
    throw new Error(`unexpected GET ${url}`);
  });
  put.mockImplementation(async (_url: string, body: { level: string | null }) => ({ setting: null, view: { ...current, label: body.level ? `${body.level} · z ustawień agenta` : current.label } }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('autonomy levels UI (PLQ-430)', () => {
  it('shows the effective level and where it comes from', async () => {
    wrap(<AutonomyPicker place={{ agentId: 'a1' }} />);
    expect(await screen.findByText('Auto · z projektu Hive5')).toBeTruthy();
    expect(get).toHaveBeenCalledWith('/api/agents/autonomy', autonomyViewSchema, { query: { agentId: 'a1' } });
  });

  it('Full is a warning chip (never amber)', () => {
    const { container } = render(<AutonomyChip view={{ effective: { level: 'full', reason: 'set', source: null } as never, label: 'Full · z tego przebiegu' }} />);
    expect(container.querySelector('[data-tone="warning"]')).toBeTruthy();
    expect(container.querySelector('[data-tone="waiting"]')).toBeNull();
  });

  it('Ask / Auto save at once; Full only after press-and-hold', async () => {
    wrap(<AutonomyPicker place={{ agentId: 'a1' }} />);
    fireEvent.click(await screen.findByRole('radio', { name: /Ask/ }));
    await waitFor(() => expect(put).toHaveBeenCalledWith('/api/agents/autonomy', { scope: 'agent', scopeId: 'a1', level: 'ask' }, autonomyUpdateResponseSchema));
    put.mockClear();

    fireEvent.click(screen.getByRole('radio', { name: /Full/ }));
    expect(put).not.toHaveBeenCalled();
    const hold = screen.getByRole('button', { name: /Przytrzymaj, aby włączyć Full/ });
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    fireEvent.pointerDown(hold, { pointerId: 1 });
    act(() => vi.advanceTimersByTime(200));
    fireEvent.pointerUp(hold, { pointerId: 1 });
    expect(put).not.toHaveBeenCalled();
    fireEvent.pointerDown(hold, { pointerId: 1 });
    act(() => vi.advanceTimersByTime(1500));
    vi.useRealTimers();
    await waitFor(() => expect(put).toHaveBeenCalledWith('/api/agents/autonomy', { scope: 'agent', scopeId: 'a1', level: 'full' }, autonomyUpdateResponseSchema));
  });

  it('the compact picker is a segmented control with one hint line; Full still needs the hold', async () => {
    wrap(<AutonomyPicker place={{ agentId: 'a1' }} compact />);
    const ask = await screen.findByRole('tab', { name: 'Ask' });
    expect(screen.queryByRole('radio')).toBeNull();
    fireEvent.click(ask);
    await waitFor(() => expect(put).toHaveBeenCalledWith('/api/agents/autonomy', { scope: 'agent', scopeId: 'a1', level: 'ask' }, autonomyUpdateResponseSchema));
    put.mockClear();
    fireEvent.click(screen.getByRole('tab', { name: 'Full' }));
    expect(put).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Przytrzymaj, aby włączyć Full/ })).toBeTruthy();
  });

  it('„Dziedzicz” removes my own value', async () => {
    current = view({ settings: [{ id: 's2', orgId: 'o1', scope: 'agent', scopeId: 'a1', userId: 'u1', level: 'auto', setBy: 'u1', setAt: new Date().toISOString() }] });
    wrap(<AutonomyPicker place={{ agentId: 'a1' }} />);
    expect(((await screen.findByRole('radio', { name: /Auto/ })) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Dziedzicz/ }));
    await waitFor(() => expect(put).toHaveBeenCalledWith('/api/agents/autonomy', { scope: 'agent', scopeId: 'a1', level: null }, autonomyUpdateResponseSchema));
  });

  describe('what applies when nothing is set (PLQ-945)', () => {
    const orgView = (over: Partial<AutonomyView> = {}) =>
      view({
        effective: { level: 'ask', reason: 'default', source: null },
        label: 'Ask · default',
        editable: { scope: 'org', scopeId: 'o1', levels: ['ask', 'auto'], canSetForEveryone: true, personal: true },
        ...over,
      });
    const radio = async (name: RegExp) => (await screen.findByRole('radio', { name })) as HTMLInputElement;

    it('the organization shows the default as selected without writing it; a click on it still saves it', async () => {
      current = orgView();
      wrap(<AutonomyPicker place={{}} />);
      const ask = await radio(/Ask.*Domyślny/);
      expect(ask.checked).toBe(true);
      expect((await radio(/Auto/)).checked).toBe(false);
      screen.getByText(/obowiązuje domyślny poziom Hive5: Ask/);
      expect(put).not.toHaveBeenCalled();
      fireEvent.click(ask);
      await waitFor(() => expect(put).toHaveBeenCalledWith('/api/agents/autonomy', { scope: 'org', scopeId: 'o1', level: 'ask', forEveryone: true }, autonomyUpdateResponseSchema));
      expect(put).toHaveBeenCalledTimes(1);
    });

    it('my own organization level is not shown as the level of everyone', async () => {
      current = orgView({
        effective: { level: 'auto', reason: 'set', source: { scope: 'org', scopeId: 'o1', forEveryone: false, settingId: 's9' } },
        settings: [{ id: 's9', orgId: 'o1', scope: 'org', scopeId: 'o1', userId: 'u1', level: 'auto', setBy: 'u1', setAt: new Date().toISOString() }],
      });
      wrap(<AutonomyPicker place={{}} />);
      expect((await radio(/Ask.*Domyślny/)).checked).toBe(true);
      fireEvent.click(screen.getByRole('checkbox', { name: 'Dla wszystkich osób' }));
      expect((await radio(/Auto/)).checked).toBe(true);
    });

    it('a narrower place marks the inherited level and says where it comes from', async () => {
      wrap(<AutonomyPicker place={{ agentId: 'a1' }} />);
      expect((await radio(/Auto.*Odziedziczony/)).checked).toBe(false);
      screen.getByText(/Obowiązuje Auto, poziom odziedziczony z projektu/);
      cleanup();
      wrap(<AutonomyPicker place={{ agentId: 'a1' }} compact />);
      await screen.findByText(/Obowiązuje Auto, poziom odziedziczony z projektu/);
    });
  });

  it('„Co Hive5 zdecydował za Ciebie” lists today’s decisions with the counter', async () => {
    const log: AutoDecisionsResponse = {
      entries: [
        {
          approvalId: 'ap1',
          runId: 'r1',
          agentId: 'a1',
          agentName: 'Budowniczy',
          title: 'Run command: npm test',
          tool: 'Bash',
          decidedAt: new Date().toISOString(),
          via: 'autonomy',
          reason: 'poziom autonomii Auto',
          level: 'auto',
          source: 'z projektu Hive5',
          ruleId: null,
          projectId: 'p1',
        },
      ],
      today: { count: 3, since: new Date().toISOString(), timeZone: 'Europe/Warsaw' },
    };
    get.mockImplementation(async () => log);
    wrap(<AutoDecisionsPage />);
    expect(await screen.findByText('Run command: npm test')).toBeTruthy();
    expect(screen.getByText('poziom autonomii Auto')).toBeTruthy();
    expect(screen.getByText(/Hive5 zdecydował dziś za Ciebie/).textContent).toContain('3 razy');
    expect(screen.getByText(/Wymagane zgody człowieka nigdy się tu nie pojawiają/)).toBeTruthy();
    const call = get.mock.calls.find((c) => c[2] && typeof c[2] === 'object' && 'query' in (c[2] as object));
    expect(call?.[2]).toMatchObject({ query: { today: '1', limit: '50' } });
  });
});
